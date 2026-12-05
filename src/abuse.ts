// Abuse guard + cost breaker. Money leaves through an inbound or browser call (a refused call is still answered with a
// short <Say> and hung up, but never opens a ConversationRelay session) and through the model and recording requests a
// session makes, so every rule here decides one thing: may this call open a session now? There is no outbound dialling
// anywhere in the code, so Twilio's traffic-pumping pattern (pay per minute to premium numbers) has nothing to ride on.
// Per-caller limits, concurrency and minute budgets are read from the SQLite calls table on the Fly volume, so they
// survive a restart. In memory (reset by a restart): the /token counters, the judge-bucket marks (server.ts), the runtime
// kill switch and the cached balance. HOUSE_CLOSED=1 in the environment survives a restart.
import type { Store } from './store.ts';

export type Bucket = 'public' | 'judge';

export interface GuardConfig {
  /** Calls one caller may open: [per hour, per rolling 24 h]. */
  perCaller: { hour: number; day: number };
  /** Same, inside the judging window (judges redial to try the tie, a question and a haggle). */
  perCallerJudging: { hour: number; day: number };
  concurrent: number;
  concurrentJudging: number;
  /** Billed minutes per rolling 24 h, split so the public bucket can never consume the judge reservation. */
  publicMinutes: number;
  judgeMinutes: number;
  /** Total billed minutes across the judging window; 0 = not enforced (sized from the funded balance by the human). */
  judgingTotalMinutes: number;
  /** Stop opening sessions when the Twilio balance is below this (USD). */
  balanceFloorUsd: number;
  /** /token per IP per hour [normal, judging], and across everyone per day. */
  tokenPerIpHour: number;
  tokenPerIpHourJudging: number;
  tokenPerDay: number;
  /** Judging window, epoch ms [from, to). Default Feb 4 00:00 PT → Feb 16 23:59 PT 2027. */
  judging: { from: number; to: number };
  /** Hard ceiling on one call (the session's own cap is 225 s; the breaker is the backstop). */
  callHardCapMs: number;
}

export const DEFAULT_GUARD: GuardConfig = {
  perCaller: { hour: 3, day: 8 },
  perCallerJudging: { hour: 6, day: 20 },
  concurrent: 2,
  concurrentJudging: 3,
  publicMinutes: 30,
  judgeMinutes: 40,
  judgingTotalMinutes: 0,
  balanceFloorUsd: 3,
  tokenPerIpHour: 20,
  tokenPerIpHourJudging: 40,
  tokenPerDay: 80,
  judging: { from: Date.UTC(2027, 1, 4, 8, 0, 0), to: Date.UTC(2027, 1, 17, 7, 59, 0) },
  callHardCapMs: 270_000,
};

export const LINES = {
  caller: 'The saleroom has your paddle for today. Call back tomorrow. Goodbye.',
  busy: 'All lines are busy. Please call again in a few minutes. Goodbye.',
  budget: "Today's line budget is spent. The board and the evidence stay open online. Goodbye.",
  closed: 'The saleroom is closed right now. The board and the evidence stay open online. Goodbye.',
};

export type Verdict = { ok: true; bucket: Bucket } | { ok: false; reason: 'caller' | 'busy' | 'budget' | 'closed'; line: string; detail?: Record<string, unknown> };

const HOUR = 3600_000, DAY = 24 * HOUR;

export class Guard {
  private killed = false;
  private balance: number | null = null;
  private balanceAt = 0;
  private tokenHits = new Map<string, number[]>();
  private tokenDay: number[] = [];

  readonly cfg: GuardConfig;
  private store: Store;
  private env: { killedByEnv: boolean };
  private now: () => number;
  constructor(store: Store, cfg: GuardConfig = DEFAULT_GUARD, env: { killedByEnv: boolean } = { killedByEnv: false }, now: () => number = Date.now) {
    this.store = store; this.cfg = cfg; this.env = env; this.now = now;
  }

  judging(t = this.now()) { return t >= this.cfg.judging.from && t < this.cfg.judging.to; }

  /** Runtime kill switch (admin endpoint); the env switch is HOUSE_CLOSED=1 and survives restarts. */
  setKilled(v: boolean) { this.killed = v; }
  get killedNow() { return this.killed || this.env.killedByEnv; }

  setBalance(usd: number | null) { this.balance = usd; this.balanceAt = this.now(); }
  get balanceUsd() { return this.balance; }
  get balanceCheckedAt() { return this.balanceAt; }

  /** Why the house is closed right now, or null. */
  closed(): 'kill' | 'balance' | null {
    if (this.killedNow) return 'kill';
    if (this.balance !== null && this.balance < this.cfg.balanceFloorUsd) return 'balance';
    return null;
  }

  /** Billed minutes (per started minute, as Twilio bills) in the last 24 h for one bucket; exempt/bench callers excluded. */
  minutesUsed(bucket: Bucket, since = this.now() - DAY, until = this.now()): number {
    const rows = this.store.db.prepare(`SELECT c.started_at AS s, c.ended_at AS e FROM calls c JOIN callers k ON k.id = c.caller_id
      WHERE c.started_at >= ? AND c.started_at < ? AND COALESCE(c.bucket,'public') = ? AND COALESCE(k.cohort,'') NOT IN ('bench','exempt')`)
      .all(new Date(since).toISOString(), new Date(until).toISOString(), bucket) as { s: string; e: string | null }[];
    let min = 0;
    for (const r of rows) {
      const start = Date.parse(r.s);
      const end = r.e ? Date.parse(r.e) : Math.min(this.now(), start + 240_000);
      min += Math.max(1, Math.ceil(Math.min(Math.max(0, end - start), 240_000) / 60_000));
    }
    return min;
  }

  /** Calls still open (no end recorded, started within the hard cap), excluding the call being admitted. */
  concurrentCalls(exceptSid: string | null): number {
    const cutoff = new Date(this.now() - this.cfg.callHardCapMs).toISOString();
    const r = this.store.db.prepare(`SELECT COUNT(*) AS n FROM calls WHERE ended_at IS NULL AND started_at > ? AND call_sid != ?`)
      .get(cutoff, exceptSid ?? '') as { n: number };
    return Number(r.n);
  }

  callsBy(hash: string, since: number): number {
    const r = this.store.db.prepare(`SELECT COUNT(*) AS n FROM calls c JOIN callers k ON k.id = c.caller_id
      WHERE k.caller_hash = ? AND c.started_at >= ?`).get(hash, new Date(since).toISOString()) as { n: number };
    return Number(r.n);
  }

  /** May this call open a ConversationRelay session? `exempt` = bench / builder allow-list (video takes repeat). */
  admit(o: { hash: string; callSid: string | null; exempt: boolean; bucket: Bucket }): Verdict {
    const closed = this.closed();
    if (closed) return { ok: false, reason: 'closed', line: LINES.closed, detail: { why: closed, balance: this.balance } };
    if (o.exempt) return { ok: true, bucket: o.bucket };
    const j = this.judging();
    const lim = j ? this.cfg.perCallerJudging : this.cfg.perCaller;
    const h = this.callsBy(o.hash, this.now() - HOUR), d = this.callsBy(o.hash, this.now() - DAY);
    if (h >= lim.hour || d >= lim.day) return { ok: false, reason: 'caller', line: LINES.caller, detail: { h, d, lim } };
    const conc = this.concurrentCalls(o.callSid), maxConc = j ? this.cfg.concurrentJudging : this.cfg.concurrent;
    if (conc >= maxConc) return { ok: false, reason: 'busy', line: LINES.busy, detail: { conc, maxConc } };
    const cap = o.bucket === 'judge' ? this.cfg.judgeMinutes : this.cfg.publicMinutes;
    const used = this.minutesUsed(o.bucket);
    if (used >= cap) return { ok: false, reason: 'budget', line: LINES.budget, detail: { bucket: o.bucket, used, cap } };
    if (j && this.cfg.judgingTotalMinutes > 0) {
      const total = this.minutesUsed('public', this.cfg.judging.from) + this.minutesUsed('judge', this.cfg.judging.from);
      if (total >= this.cfg.judgingTotalMinutes) return { ok: false, reason: 'budget', line: LINES.budget, detail: { total, cap: this.cfg.judgingTotalMinutes } };
    }
    return { ok: true, bucket: o.bucket };
  }

  /** /token rate limit: per IP per hour and across everyone per day. Exempt callers skip it. */
  token(ip: string, exempt: boolean): { ok: true } | { ok: false; retryAfterS: number; why: 'ip' | 'day' } {
    const t = this.now();
    if (exempt) return { ok: true };
    const lim = this.judging(t) ? this.cfg.tokenPerIpHourJudging : this.cfg.tokenPerIpHour;
    const hits = (this.tokenHits.get(ip) ?? []).filter(x => t - x < HOUR);
    this.tokenDay = this.tokenDay.filter(x => t - x < DAY);
    if (hits.length >= lim) return { ok: false, retryAfterS: Math.ceil((HOUR - (t - hits[0]!)) / 1000), why: 'ip' };
    if (this.tokenDay.length >= this.cfg.tokenPerDay) return { ok: false, retryAfterS: Math.ceil((DAY - (t - this.tokenDay[0]!)) / 1000), why: 'day' };
    hits.push(t); this.tokenHits.set(ip, hits); this.tokenDay.push(t);
    if (this.tokenHits.size > 5000) for (const [k, v] of this.tokenHits) if (!v.some(x => t - x < HOUR)) this.tokenHits.delete(k);
    return { ok: true };
  }

  status() {
    return { closed: this.closed(), killed: this.killedNow, balanceUsd: this.balance, floorUsd: this.cfg.balanceFloorUsd,
      judging: this.judging(), minutes: { public: this.minutesUsed('public'), judge: this.minutesUsed('judge'),
        publicCap: this.cfg.publicMinutes, judgeCap: this.cfg.judgeMinutes }, concurrent: this.concurrentCalls(null) };
  }
}

/** Twilio account balance in USD (null when it cannot be read). Injectable so tests never touch the network. */
export async function fetchBalance(accountSid: string, user: string, pass: string, fetchImpl: typeof fetch = fetch): Promise<number | null> {
  try {
    const r = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Balance.json`, {
      headers: { authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json() as { balance?: string };
    const n = Number(j.balance);
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}
