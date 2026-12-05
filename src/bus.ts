// Live board bus: turns the per-call session log rows into public line states for the SOLD board, /call and
// /relay-log, and fans them out over Server-Sent Events. Read-only: nothing here can change a call, a price or a
// sale. The board only reports what the call already did. Phone numbers and call SIDs never leave this file, and neither
// does caller speech except on synthetic bench lines (a line is identified by a random id and its paddle number).
import crypto from 'node:crypto';
import type http from 'node:http';
import type { LogRow } from './sessionlog.ts';
import type { PoolObject } from './catalogue.ts';

export interface LotView {
  lotNo: number; title: string; maker: string; date: string; medium: string; credit: string;
  img: string; url: string; estLow: number | null; estHigh: number | null;
}
export interface TapePhrase { seq: number; text: string; price: number | null; played: boolean }
export interface SoldView {
  outcome: 'sold_caller' | 'sold_room' | 'abandoned'; price: number | null; tie: boolean; rule: string | null; heard: string | null;
}
export interface LineState {
  id: string; paddle: number; bench: boolean; channel: 'pstn' | 'browser';
  state: 'connected' | 'intro' | 'clock' | 'frozen' | 'sold' | 'ended';
  lot: LotView | null; price: number | null; ladder: number[];
  tape: TapePhrase[]; cut: { seq: number; heard: string } | null; sold: SoldView | null; at: number;
}
export interface Hammer {
  ts: number; paddle: number | null; lotNo: number; title: string; price: number | null; outcome: SoldView['outcome'];
  heard: string | null; tie: boolean; bench: boolean;
}
export interface LineMeta { paddle: number; identity: string | null; bench: boolean; channel: 'pstn' | 'browser' }
export interface Filter { me?: string; line?: number; relay?: boolean }

interface Sub { res: http.ServerResponse; f: Filter; ping: NodeJS.Timeout }
interface Entry { meta: LineMeta; state: LineState; est: Map<number, [number, number]>; lastT: number }

const TAPE_KEEP = 8;
const MAX_SUBS = 150;

export class LiveBus {
  private entries = new Map<string, Entry>();
  private subs = new Set<Sub>();
  private poolById: Map<number, PoolObject>;
  /** Public image URL for a pool object (the server proxies and caches the Met image so the page makes no third-party request). */
  private imgUrl = (id: number) => `/img/${id}.jpg`;

  constructor(pool: PoolObject[]) { this.poolById = new Map(pool.map(o => [o.id, o])); }

  get subscriberCount() { return this.subs.size; }
  lines(): LineState[] { return [...this.entries.values()].map(e => e.state); }

  open(callSid: string, meta: LineMeta) {
    const state: LineState = { id: crypto.randomBytes(4).toString('hex'), paddle: meta.paddle, bench: meta.bench, channel: meta.channel,
      state: 'connected', lot: null, price: null, ladder: [], tape: [], cut: null, sold: null, at: Date.now() };
    this.entries.set(callSid, { meta, state, est: new Map(), lastT: 0 });
    this.pushLine(this.entries.get(callSid)!);
  }

  /** Called for every session log row of an open call. */
  row(callSid: string, r: LogRow) {
    const e = this.entries.get(callSid);
    if (!e) return;
    const s = e.state;
    let changed = true;
    switch (r.k) {
      case 'plan': {
        for (const x of (r.rounds as { lotNo: number; est: [number, number] }[] | undefined) ?? []) e.est.set(x.lotNo, x.est);
        changed = false; break;
      }
      case 'round-start': {
        const obj = this.poolById.get(Number(r.objectId));
        const est = e.est.get(Number(r.lotNo));
        s.lot = obj ? { lotNo: Number(r.lotNo), title: obj.title, maker: obj.maker, date: obj.date, medium: obj.medium, credit: obj.credit,
          img: this.imgUrl(obj.id), url: obj.url, estLow: est?.[0] ?? null, estHigh: est?.[1] ?? null } : null;
        s.ladder = Array.isArray(r.ladder) ? (r.ladder as number[]) : [];
        s.state = 'intro'; s.price = null; s.tape = []; s.cut = null; s.sold = null; break;
      }
      case 'clock-start': s.state = 'clock'; break;
      case 'out-text': {
        if (r.kind !== 'clock') { changed = false; break; }
        const price = typeof r.price === 'number' ? r.price : null;
        s.tape.push({ seq: Number(r.seq), text: String(r.text ?? '').trim(), price, played: false });
        if (s.tape.length > TAPE_KEEP) s.tape.shift();
        if (price !== null) s.price = price;
        s.state = 'clock'; s.cut = null; break;
      }
      case 'phrase-played': {
        const p = s.tape.find(x => x.seq === Number(r.seq));
        if (!p) { changed = false; break; }
        p.played = true; break;
      }
      case 'in-interrupt': {
        if (s.state !== 'clock') { changed = false; break; }
        const m = (r.msg ?? {}) as { utteranceUntilInterrupt?: string };
        const last = [...s.tape].reverse().find(x => !x.played) ?? s.tape[s.tape.length - 1];
        if (!last) { changed = false; break; }
        s.cut = { seq: last.seq, heard: String(m.utteranceUntilInterrupt ?? '').trim() };
        s.state = 'frozen'; break;
      }
      case 'round-outcome': {
        const outcome = r.outcome as SoldView['outcome'];
        const price = typeof r.hammerPrice === 'number' ? r.hammerPrice : null;
        s.sold = { outcome, price, tie: Boolean(r.ambiguous), rule: (r.rule as string | null) ?? null, heard: (r.heardText as string | null) ?? null };
        if (price !== null) s.price = price;
        s.state = 'sold';
        if (outcome !== 'abandoned') this.hammer(e, r);
        break;
      }
      case 'out-end': s.state = 'ended'; break;
      default: changed = false;
    }
    if (changed) { s.at = Date.now(); this.pushLine(e); }
    this.relay(e, r);
  }

  /** The call is over: tell subscribers and forget the line at once (the board page itself keeps the last hammer on screen). */
  close(callSid: string) {
    const e = this.entries.get(callSid);
    if (!e) return;
    e.state.state = 'ended'; e.state.at = Date.now(); this.pushLine(e);
    this.entries.delete(callSid);
    this.send(s => this.match(s.f, e.meta), 'gone', { id: e.state.id });
  }

  private hammer(e: Entry, r: LogRow) {
    const obj = this.poolById.get(Number(r.objectId));
    const sold = e.state.sold!;
    const h: Hammer = { ts: Date.now(), paddle: sold.outcome === 'sold_caller' ? e.meta.paddle : null, lotNo: Number(r.lotNo),
      title: obj?.title ?? 'Lot', price: sold.price, outcome: sold.outcome, heard: sold.heard, tie: sold.tie, bench: e.meta.bench };
    this.send(() => true, 'sold', h);
  }

  private relay(e: Entry, r: LogRow) {
    if (!/^(in-|out-)/.test(r.k)) return;
    // Types and non-speech fields only: what the caller said is theirs, and never goes on a public page (bench excepted).
    const m = (r.msg ?? {}) as Record<string, unknown>;
    const speech = e.meta.bench;
    let detail: Record<string, unknown> = {};
    if (r.k === 'in-prompt') detail = { last: m.last, words: String(m.voicePrompt ?? '').split(/\s+/).filter(Boolean).length, ...(speech ? { text: m.voicePrompt } : {}) };
    else if (r.k === 'in-interrupt') detail = { utteranceUntilInterrupt: m.utteranceUntilInterrupt, durationUntilInterruptMs: m.durationUntilInterruptMs };
    else if (r.k === 'in-dtmf') detail = { digit: (m.dtmf as { digit?: string } | undefined)?.digit ?? m.digit };
    else if (r.k === 'in-info') detail = { name: m.name };
    else if (r.k === 'out-text') detail = { price: r.price, kind: r.kind, interruptible: r.interruptible, text: r.text };
    else if (r.k === 'out-play') detail = { source: 'gavel' };
    else if (r.k === 'out-end') detail = { reason: r.reason };
    else if (r.k === 'in-setup') detail = { callStatus: m.callStatus };
    const dt = e.lastT ? Math.round((r.t - e.lastT) * 10) / 10 : 0;
    e.lastT = r.t;
    this.send(s => s.f.relay === true && this.match(s.f, e.meta), 'relay', { line: e.state.id, paddle: e.meta.paddle,
      type: r.k.replace(/^(in|out)-/, ''), dir: r.k.startsWith('in-') ? 'in' : 'out', dtMs: dt, ...detail });
  }

  private match(f: Filter, m: LineMeta): boolean {
    if (f.me) return m.identity === f.me;
    if (f.line !== undefined) return m.paddle === f.line;
    return true;
  }

  private pushLine(e: Entry) { this.send(s => this.match(s.f, e.meta), 'line', e.state); }

  private send(pick: (s: Sub) => boolean, event: string, data: unknown) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const s of this.subs) if (pick(s)) { try { s.res.write(frame); } catch { this.drop(s); } }
  }

  /** Attach an SSE response. Returns false when the subscriber cap is reached (the caller answers 503). */
  subscribe(req: http.IncomingMessage, res: http.ServerResponse, f: Filter): boolean {
    if (this.subs.size >= MAX_SUBS) return false;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\n\n');
    const sub: Sub = { res, f, ping: setInterval(() => { try { res.write(': ping\n\n'); } catch { this.drop(sub); } }, 15000) };
    sub.ping.unref();
    this.subs.add(sub);
    for (const e of this.entries.values()) if (this.match(f, e.meta)) res.write(`event: line\ndata: ${JSON.stringify(e.state)}\n\n`);
    res.write(`event: ready\ndata: {}\n\n`);
    req.on('close', () => this.drop(sub));
    return true;
  }

  private drop(s: Sub) { clearInterval(s.ping); this.subs.delete(s); }

  closeAll() { for (const s of [...this.subs]) { try { s.res.end(); } catch { /* gone */ } this.drop(s); } }
}
