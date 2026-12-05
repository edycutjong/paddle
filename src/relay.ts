// The measurement probe: a bench-only ConversationRelay session (customParameter mode=probe, accepted only from the
// bench caller identity) that chants plain clock rounds so event shapes, keypad→interrupt timing and phrase durations
// can be measured on real calls. No resolver, no model, no sale: a bid freezes the clock and the raw evidence is
// logged. Callers get the full saleroom in session.ts. Also home to the transport types both sessions share.
import { clockPhrase, priceWords, norm } from './words.ts';
import type { SessionLog } from './sessionlog.ts';

/** `send` returns false when nothing was transmitted (no open socket); `void` counts as sent. */
export interface Outbound { send(msg: Record<string, unknown>): boolean | void }

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(h: unknown): void;
  now(): number;
}
export const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms), clear: h => clearTimeout(h as NodeJS.Timeout), now: () => performance.now(),
};

export interface RoundSpec { start: number; step: number; phrases: number }

export interface SessionPlan {
  mode: 'public' | 'probe';
  rounds: RoundSpec[];
  /** Minimum time between two clock sends. */
  cadenceMs: number;
  /** 'played': send the next phrase only once ConversationRelay reports the previous one played (`info tokensPlayed`),
   *  so nothing queues behind the caller's ear. 'timer': fixed cadence (P0c). P1a measured phrases of 1.5–1.96 s
   *  against a 1.5 s timer: by the floor the caller heard the clock 5.3 s behind what had been sent. */
  pacing: 'played' | 'timer';
  /** 'played' pacing: send anyway if no tokensPlayed confirms the phrase within this long (logged). */
  playedFallbackMs: number;
  /** public: start the first round this long after setup if no speaker event says the greeting ended. */
  greetingFallbackMs: number;
  /** probe: rounds start at syncAnchor + leadMs + k * periodMs (the bench caller's DTMF is the anchor). */
  leadMs: number;
  periodMs: number;
  /** probe: start anyway if the sync DTMF never arrives. */
  syncFallbackMs: number;
}

export const PUBLIC_PLAN: SessionPlan = {
  mode: 'public', rounds: [{ start: 300, step: 40, phrases: 7 }], cadenceMs: 1000, pacing: 'played', playedFallbackMs: 4500,
  greetingFallbackMs: 11000, leadMs: 0, periodMs: 0, syncFallbackMs: 0,
};

export function probePlan(rounds = 8): SessionPlan {
  const r: RoundSpec[] = [];
  for (let k = 0; k < rounds; k++) r.push({ start: 500 - 20 * k, step: [20, 40, 25, 50][k % 4], phrases: 7 });
  return { mode: 'probe', rounds: r, cadenceMs: 1000, pacing: 'played', playedFallbackMs: 4500, greetingFallbackMs: 0,
    leadMs: 1500, periodMs: 18000,
    syncFallbackMs: 14000 };
}

export const LINES = {
  testLot: 'Lot one is a test lot from the house. The clock starts at three hundred. ',
  probeLot: (k: number) => `Lot ${priceWords(k + 1)}. `,
  stopped: 'Bid heard. The clock has stopped. ',
  passed: 'No bid on this one. ',
  close: "That's the test sale. The full saleroom opens soon. Goodbye. ",
} as const;

type State = 'greeting' | 'clock' | 'frozen' | 'between' | 'closing' | 'ended';

export class RelaySession {
  state: State = 'greeting';
  round = -1;
  private phraseIdx = 0;
  /** The clock/intro phrase waiting for its tokensPlayed confirmation ('played' pacing). */
  private pending: { round: number; idx: number; text: string; t: number } | null = null;
  private timers = new Set<unknown>();
  private anchor: number | null = null;
  readonly sent: { round: number; seq: number; price: number | null; text: string; t: number }[] = [];
  private seq = 0;

  readonly plan: SessionPlan;
  private out: Outbound;
  private log: SessionLog;
  private timers_: Timers;

  constructor(plan: SessionPlan, out: Outbound, log: SessionLog, timers: Timers = realTimers) {
    this.plan = plan; this.out = out; this.log = log; this.timers_ = timers;
  }

  private later(fn: () => void, ms: number) {
    const h = this.timers_.set(() => { this.timers.delete(h); fn(); }, Math.max(0, ms));
    this.timers.add(h);
  }

  private say(text: string, opts: { price?: number | null; interruptible: boolean; last?: boolean; kind: string }) {
    const msg = { type: 'text', token: text, last: opts.last ?? true, interruptible: opts.interruptible, preemptible: false };
    this.out.send(msg);
    const row = this.log.add('out-text', { round: this.round, seq: this.seq, price: opts.price ?? null, text, kind: opts.kind,
      interruptible: opts.interruptible });
    this.sent.push({ round: this.round, seq: this.seq++, price: opts.price ?? null, text, t: row.t });
  }

  /** Called after the `setup` message has been logged. */
  begin() {
    if (this.plan.mode === 'public') this.later(() => this.greetingDone('fallback-timer'), this.plan.greetingFallbackMs);
    else this.later(() => this.sync('fallback-no-dtmf'), this.plan.syncFallbackMs);
  }

  private greetingDone(src: string) {
    if (this.state !== 'greeting') return;
    this.log.add('greeting-done', { src });
    this.startRound(0);
  }

  private sync(src: string) {
    if (this.anchor !== null) return;
    this.anchor = this.timers_.now();
    this.log.add('sync-anchor', { src });
    this.plan.rounds.forEach((_, k) => this.later(() => this.startRound(k), this.plan.leadMs + k * this.plan.periodMs));
    this.later(() => this.close(), this.plan.leadMs + this.plan.rounds.length * this.plan.periodMs);
  }

  private startRound(k: number) {
    if (this.state === 'closing' || this.state === 'ended') return;
    const spec = this.plan.rounds[k];
    if (!spec) return this.close();
    this.round = k; this.phraseIdx = 0; this.state = 'clock'; this.pending = null;
    this.log.add('round-start', { round: k, spec });
    const intro = this.plan.mode === 'public' ? LINES.testLot : LINES.probeLot(k);
    this.say(intro, { interruptible: true, kind: 'intro' });
    this.scheduleNext(k, intro);
  }

  /** After a send: wait for the cadence (timer pacing) or the phrase's tokensPlayed (played pacing). */
  private scheduleNext(k: number, text: string) {
    const idx = this.phraseIdx;
    if (this.plan.pacing === 'timer') return this.later(() => this.tick(k, idx), this.plan.cadenceMs);
    this.pending = { round: k, idx, text, t: this.timers_.now() };
    this.later(() => {
      if (this.pending && this.pending.round === k && this.pending.idx === idx) {
        this.log.add('pace-fallback', { round: k, idx, text });
        this.pending = null;
        this.tick(k, idx);
      }
    }, this.plan.playedFallbackMs);
  }

  private onPlayed(value: string) {
    const p = this.pending;
    if (!p || !value || !norm(p.text).endsWith(norm(value))) return;
    this.pending = null;
    const since = this.timers_.now() - p.t;
    this.log.add('phrase-played', { round: p.round, idx: p.idx, sinceSendMs: Math.round(since * 10) / 10 });
    this.later(() => this.tick(p.round, p.idx), this.plan.cadenceMs - since);
  }

  private tick(k: number, idx: number) {
    if (this.state !== 'clock' || this.round !== k || this.phraseIdx !== idx) return;
    const spec = this.plan.rounds[k];
    if (this.phraseIdx >= spec.phrases) return this.endRound(k, 'floor');
    const price = spec.start - spec.step * this.phraseIdx++;
    const text = clockPhrase(price);
    this.say(text, { price, interruptible: true, kind: 'clock' });
    this.scheduleNext(k, text);
  }

  private endRound(k: number, why: 'floor' | 'bid') {
    if (this.round !== k) return;
    this.state = 'between';
    this.log.add('round-end', { round: k, why });
    this.say(why === 'bid' ? LINES.stopped : LINES.passed, { interruptible: false, kind: 'outcome' });
    if (this.plan.mode === 'public') this.later(() => this.close(), 2500);
  }

  private close() {
    if (this.state === 'closing' || this.state === 'ended') return;
    this.state = 'closing';
    this.say(LINES.close, { interruptible: false, kind: 'close' });
    // Give the TTS time to play the closing line, then hand the call back to Twilio with a JSON-encoded string.
    this.later(() => {
      this.out.send({ type: 'end', handoffData: JSON.stringify({ reason: 'test-sale-complete', rounds: this.round + 1 }) });
      this.log.add('out-end');
      this.state = 'ended';
    }, 5000);
  }

  /** Every inbound message after setup. */
  onMessage(m: Record<string, unknown>) {
    this.log.add('in-' + String(m.type), { msg: m });
    switch (m.type) {
      case 'dtmf':
        if (this.plan.mode === 'probe' && this.anchor === null) return this.sync('dtmf');
        if (this.state === 'clock') this.freeze('dtmf', m);
        return;
      case 'interrupt':
        if (this.state === 'clock') this.freeze('interrupt', m);
        else this.log.add('interrupt-outside-clock', { state: this.state });
        return;
      case 'info':
        // Shapes measured in P1a (item 3): {type:'info', name:'agentSpeaking'|'clientSpeaking', value:'on'|'off'},
        // {type:'info', name:'tokensPlayed', value:'<one sentence>'} sent when that sentence has finished playing,
        // {type:'info', name:'configUpdated', value:{...}}.
        if (m.name === 'agentSpeaking' && m.value === 'off' && this.state === 'greeting' && this.plan.mode === 'public') {
          this.greetingDone('agent-speaking-off');
        }
        if (m.name === 'tokensPlayed' && typeof m.value === 'string') this.onPlayed(m.value);
        return;
      default:
        return;
    }
  }

  private freeze(src: 'dtmf' | 'interrupt', m: Record<string, unknown>) {
    const k = this.round;
    this.state = 'frozen';
    this.pending = null;
    const lastSent = [...this.sent].reverse().find(s => s.round === k && s.price !== null);
    this.log.add('freeze', { round: k, src, lastSentPrice: lastSent?.price ?? null,
      utteranceUntilInterrupt: m.utteranceUntilInterrupt ?? null, durationUntilInterruptMs: m.durationUntilInterruptMs ?? null });
    this.later(() => this.endRound(k, 'bid'), src === 'dtmf' ? 300 : 0);
  }

  dispose() {
    for (const h of this.timers) this.timers_.clear(h);
    this.timers.clear();
    this.state = 'ended';
  }
}
