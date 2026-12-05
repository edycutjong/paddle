// The paddle record: SQLite on the Fly volume (node:sqlite, no native build). One machine, one writer.
// No raw phone numbers are stored: a caller is HMAC-SHA256(PADDLE_SECRET, From | browser id).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS callers (
  id INTEGER PRIMARY KEY, caller_hash TEXT UNIQUE NOT NULL,
  paddle_no INTEGER UNIQUE NOT NULL,
  channel TEXT CHECK (channel IN ('pstn','browser')),
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
  cohort TEXT
);
CREATE TABLE IF NOT EXISTS calls (
  call_sid TEXT PRIMARY KEY, caller_id INTEGER REFERENCES callers(id),
  started_at TEXT, ended_at TEXT, end_reason TEXT, recording_sid TEXT, lots_offered INTEGER DEFAULT 0,
  profile TEXT
);
CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY, call_sid TEXT REFERENCES calls(call_sid), day TEXT, lot_no INTEGER, object_id INTEGER,
  outcome TEXT CHECK (outcome IN ('sold_caller','sold_room','abandoned')),
  hammer_price INTEGER, room_price INTEGER, heard_text TEXT, duration_until_interrupt_ms INTEGER,
  rule TEXT, ambiguous INTEGER DEFAULT 0, bid_channel TEXT, bid_text TEXT,
  sent_price INTEGER, sent_log TEXT,
  t_round_start REAL, t_interrupt REAL, t_bid REAL, t_sold REAL,
  teaching INTEGER DEFAULT 0, created_at TEXT,
  UNIQUE(call_sid, lot_no)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, call_sid TEXT, ts INTEGER, kind TEXT, detail TEXT
);
CREATE INDEX IF NOT EXISTS rounds_day ON rounds(day);
CREATE INDEX IF NOT EXISTS calls_caller ON calls(caller_id);
`;

export interface Caller { id: number; paddleNo: number; calls: number; lotsWon: number; cohort: string | null; returning: boolean }

export interface RoundRow {
  callSid: string; day: string; lotNo: number; objectId: number;
  outcome: 'sold_caller' | 'sold_room' | 'abandoned';
  hammerPrice: number | null; roomPrice: number; heardText: string | null; durationUntilInterruptMs: number | null;
  rule: string | null; ambiguous: boolean; bidChannel: string | null; bidText: string | null; sentPrice: number | null;
  sentLog: unknown; tRoundStart: number | null; tInterrupt: number | null; tBid: number | null; tSold: number | null;
  teaching: boolean;
  /** The round's clock ladder (start → floor), so the frozen dial can be drawn exactly as the live one was. */
  ladder?: number[];
}

export interface HammerRow {
  at: string; lotNo: number; objectId: number; outcome: 'sold_caller' | 'sold_room'; price: number | null; roomPrice: number;
  heard: string | null; rule: string | null; tie: boolean; paddle: number | null; sentLog: string; ladder: string | null;
}

export function callerHash(secret: string, from: string): string {
  return crypto.createHmac('sha256', secret).update(from).digest('hex');
}

export class Store {
  readonly db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;');
    this.db.exec(SCHEMA);
    // Additive migration for volumes created before P1d: the guard's minute budgets are split by bucket.
    const cols = (this.db.prepare('PRAGMA table_info(calls)').all() as { name: string }[]).map(c => c.name);
    if (!cols.includes('bucket')) this.db.exec("ALTER TABLE calls ADD COLUMN bucket TEXT DEFAULT 'public'");
    const rcols = (this.db.prepare('PRAGMA table_info(rounds)').all() as { name: string }[]).map(c => c.name);
    if (!rcols.includes('ladder')) this.db.exec('ALTER TABLE rounds ADD COLUMN ladder TEXT');
  }

  /** Look up (or create) the caller and count this call. Paddle numbers 100..999, first free slot from a hash start. */
  touchCaller(hash: string, channel: 'pstn' | 'browser', cohort: string | null = null): Caller {
    const now = new Date().toISOString();
    let row = this.db.prepare('SELECT id, paddle_no, calls, cohort FROM callers WHERE caller_hash = ?').get(hash) as
      { id: number; paddle_no: number; calls: number; cohort: string | null } | undefined;
    const returning = Boolean(row && row.calls > 0);
    if (!row) {
      const taken = new Set((this.db.prepare('SELECT paddle_no FROM callers').all() as { paddle_no: number }[]).map(r => r.paddle_no));
      let p = 100 + (crypto.createHash('sha256').update(hash).digest().readUInt32BE(0) % 900);
      for (let i = 0; i < 900 && taken.has(p); i++) p = p === 999 ? 100 : p + 1;
      if (taken.has(p)) throw new Error('no free paddle numbers');
      this.db.prepare('INSERT INTO callers (caller_hash, paddle_no, channel, first_seen, last_seen, calls, cohort) VALUES (?,?,?,?,?,0,?)')
        .run(hash, p, channel, now, now, cohort);
      row = { id: Number((this.db.prepare('SELECT last_insert_rowid() AS i').get() as { i: number }).i), paddle_no: p, calls: 0, cohort };
    }
    this.db.prepare('UPDATE callers SET calls = calls + 1, last_seen = ? WHERE id = ?').run(now, row.id);
    return { id: row.id, paddleNo: row.paddle_no, calls: row.calls + 1, lotsWon: this.lotsWon(row.id), cohort: row.cohort, returning };
  }

  lotsWon(callerId: number): number {
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM rounds r JOIN calls c ON c.call_sid = r.call_sid
      WHERE c.caller_id = ? AND r.outcome = 'sold_caller'`).get(callerId) as { n: number };
    return Number(r.n);
  }

  startCall(callSid: string, callerId: number, profile: string, bucket: 'public' | 'judge' = 'public') {
    this.db.prepare('INSERT OR IGNORE INTO calls (call_sid, caller_id, started_at, profile, bucket) VALUES (?,?,?,?,?)')
      .run(callSid, callerId, new Date().toISOString(), profile, bucket);
  }

  /** Mark a caller (builder allow-list) so the guard's budgets and the public hammer list can tell them apart. */
  setCohort(callerId: number, cohort: string) {
    this.db.prepare('UPDATE callers SET cohort = ? WHERE id = ? AND cohort IS NULL').run(cohort, callerId);
  }

  /** Hammers for a catalogue day, newest first. Bench (synthetic-voice) calls are not public sales. */
  hammers(day: string, limit = 50): HammerRow[] {
    return (this.db.prepare(`SELECT r.created_at AS at, r.lot_no AS lotNo, r.object_id AS objectId, r.outcome, r.hammer_price AS price,
      r.room_price AS roomPrice, r.heard_text AS heard, r.rule, r.ambiguous, r.sent_log AS sentLog, r.ladder AS ladder, k.paddle_no AS paddle
      FROM rounds r JOIN calls c ON c.call_sid = r.call_sid JOIN callers k ON k.id = c.caller_id
      WHERE r.day = ? AND r.outcome != 'abandoned' AND COALESCE(k.cohort,'') NOT IN ('bench','test')
      ORDER BY r.id DESC LIMIT ?`).all(day, limit) as Record<string, unknown>[]).map(x => ({
      at: String(x.at), lotNo: Number(x.lotNo), objectId: Number(x.objectId), outcome: x.outcome as HammerRow['outcome'],
      price: x.price === null ? null : Number(x.price), roomPrice: Number(x.roomPrice), heard: (x.heard as string | null) ?? null,
      rule: (x.rule as string | null) ?? null, tie: Number(x.ambiguous) === 1, sentLog: String(x.sentLog ?? '[]'), ladder: x.ladder ? String(x.ladder) : null, paddle: x.outcome === 'sold_caller' ? Number(x.paddle) : null }));
  }

  /** The most recent real hammer on any day (the idle dial's frozen state). */
  lastHammerDay(): string | null {
    const r = this.db.prepare(`SELECT r.day AS day FROM rounds r JOIN calls c ON c.call_sid = r.call_sid JOIN callers k ON k.id = c.caller_id
      WHERE r.outcome != 'abandoned' AND COALESCE(k.cohort,'') NOT IN ('bench','test') ORDER BY r.id DESC LIMIT 1`).get() as { day?: string } | undefined;
    return r?.day ?? null;
  }

  /** The caller row for a hash, if one exists (no side effects, unlike touchCaller). */
  callerByHash(hash: string): { id: number; cohort: string | null } | null {
    const r = this.db.prepare('SELECT id, cohort FROM callers WHERE caller_hash = ?').get(hash) as { id: number; cohort: string | null } | undefined;
    return r ?? null;
  }

  callCaller(callSid: string): Caller | null {
    const r = this.db.prepare(`SELECT k.id, k.paddle_no, k.calls, k.cohort FROM calls c JOIN callers k ON k.id = c.caller_id
      WHERE c.call_sid = ?`).get(callSid) as { id: number; paddle_no: number; calls: number; cohort: string | null } | undefined;
    if (!r) return null;
    return { id: r.id, paddleNo: r.paddle_no, calls: r.calls, lotsWon: this.lotsWon(r.id), cohort: r.cohort, returning: r.calls > 1 };
  }

  setRecording(callSid: string, sid: string | null) {
    this.db.prepare('UPDATE calls SET recording_sid = ? WHERE call_sid = ?').run(sid, callSid);
  }

  endCall(callSid: string, reason: string, lotsOffered?: number) {
    this.db.prepare(`UPDATE calls SET ended_at = COALESCE(ended_at, ?), end_reason = COALESCE(end_reason, ?),
      lots_offered = COALESCE(?, lots_offered) WHERE call_sid = ?`).run(new Date().toISOString(), reason, lotsOffered ?? null, callSid);
  }

  /** Exactly one outcome per round: the UNIQUE(call_sid, lot_no) index is the backstop. Returns false if a row existed. */
  writeRound(r: RoundRow): boolean {
    try {
      this.db.prepare(`INSERT INTO rounds (call_sid, day, lot_no, object_id, outcome, hammer_price, room_price, heard_text,
        duration_until_interrupt_ms, rule, ambiguous, bid_channel, bid_text, sent_price, sent_log, t_round_start, t_interrupt,
        t_bid, t_sold, teaching, created_at, ladder) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        r.callSid, r.day, r.lotNo, r.objectId, r.outcome, r.hammerPrice, r.roomPrice, r.heardText, r.durationUntilInterruptMs,
        r.rule, r.ambiguous ? 1 : 0, r.bidChannel, r.bidText, r.sentPrice, JSON.stringify(r.sentLog), r.tRoundStart,
        r.tInterrupt, r.tBid, r.tSold, r.teaching ? 1 : 0, new Date().toISOString(), r.ladder ? JSON.stringify(r.ladder) : null);
      return true;
    } catch (e) {
      if (String((e as Error).message).includes('UNIQUE')) return false;
      throw e;
    }
  }

  event(callSid: string | null, kind: string, detail: unknown) {
    this.db.prepare('INSERT INTO events (call_sid, ts, kind, detail) VALUES (?,?,?,?)').run(callSid, Date.now(), kind, JSON.stringify(detail));
  }

  rounds(callSid: string): Record<string, unknown>[] {
    return this.db.prepare('SELECT * FROM rounds WHERE call_sid = ? ORDER BY lot_no').all(callSid) as Record<string, unknown>[];
  }

  close() { this.db.close(); }
}
