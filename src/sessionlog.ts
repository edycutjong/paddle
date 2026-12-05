// Per-call event log. Every inbound ConversationRelay message and every outbound token is written with a
// high-resolution timestamp, one JSON object per line, so the measurement scripts can recompute every latency
// from raw rows. Phone numbers never enter the log: PSTN identities are reduced to a kind.
import fs from 'node:fs';
import path from 'node:path';

export interface LogRow { t: number; wall: number; k: string; [x: string]: unknown }

/** Monotonic ms with µs resolution, plus the epoch ms of the same instant. */
export function stamp(): { t: number; wall: number } {
  const t = performance.now();
  return { t: Math.round(t * 1000) / 1000, wall: Math.round((performance.timeOrigin + t) * 1000) / 1000 };
}

/** A phone number: 10–15 digits, optionally led by + and separated by spaces, dots, dashes or brackets. ISO dates
 *  (8 digits) and prices stay readable (P1b: the old 8+-character rule redacted every catalogue day). */
const PHONE = /\+?\(?\d(?:[\s().-]{0,2}\d){9,14}/g;

/** Redact anything that looks like a phone number; keep Voice SDK client identities (client:...). */
export function scrub<T>(v: T): T {
  if (typeof v === 'string') return (v.startsWith('client:') ? v : v.replace(PHONE, '[number]')) as T;
  if (Array.isArray(v)) return v.map(scrub) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = scrub(x);
    return o as T;
  }
  return v;
}

export class SessionLog {
  readonly rows: LogRow[] = [];
  private file: string | null;
  readonly callSid: string;
  /** Rows kept in memory (the file, when there is one, keeps them all). The house log is fed by unsigned requests,
   *  so it must not grow without bound on a 256 MB machine. */
  private readonly maxRows: number;
  /** Rows dropped from memory by the cap. */
  dropped = 0;
  constructor(dir: string | null, callSid: string, maxRows = Infinity) {
    this.callSid = callSid;
    this.maxRows = maxRows;
    this.file = null;
    if (dir && /^CA[0-9a-f]{32}$/.test(callSid)) {
      fs.mkdirSync(dir, { recursive: true });
      this.file = path.join(dir, `${callSid}.jsonl`);
    }
  }
  add(k: string, o: Record<string, unknown> = {}): LogRow {
    const row: LogRow = { ...stamp(), k, ...scrub(o) };
    this.rows.push(row);
    if (this.rows.length > this.maxRows) { this.rows.shift(); this.dropped++; }
    if (this.file) fs.appendFile(this.file, JSON.stringify(row) + '\n', () => {});
    return row;
  }
}

export function readSessionFile(dir: string, callSid: string): LogRow[] | null {
  if (!/^CA[0-9a-f]{32}$/.test(callSid)) return null;
  const f = path.join(dir, `${callSid}.jsonl`);
  if (!fs.existsSync(f)) return null;
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as LogRow);
}
