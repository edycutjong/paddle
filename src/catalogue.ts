// Today's catalogue, game values and the room reserve. All deterministic: the same day gives the same three lots
// everywhere, the same call gives the same hidden room reserve, so every outcome can be audited after the call.
// Values are GAME values for a phone auction game, never appraisals.
import crypto from 'node:crypto';
import fs from 'node:fs';

export interface PoolObject {
  id: number; category: string; title: string; maker: string; date: string; place: string; medium: string;
  credit: string; image: string; url: string;
}

export interface Lot {
  day: string; lotNo: number; obj: PoolObject;
  estLow: number; estHigh: number; start: number; step: number; floor: number;
}

/** One round of one lot on one call. */
export interface RoundPlan {
  lot: Lot;
  /** Clock prices, start → floor (the teaching lot's ladder is capped at 6 phrases). */
  ladder: number[];
  /** The room buys at the last price spoken once the next price would fall below this. */
  roomPrice: number;
  teaching: boolean;
  /** Who buys for the room (a narrated character, disclosed as such). */
  roomBidder: string;
}

export const STEPS = [10, 20, 25, 40, 50, 60] as const;
export const MAX_PHRASES = 12;
export const TEACHING_PHRASES = 6;
export const ROOM_BIDDERS = ['The lady in green', 'The gentleman at the back', 'A commission bid on the book'];

export function loadPool(file: string): PoolObject[] {
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as { objects: PoolObject[] }).objects;
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest();

/** The catalogue day: the America/New_York date whose 09:00 most recently passed (a day runs 09:00 → 08:59 ET). */
export function catalogueDay(now: Date = new Date()): string {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(now).map(x => [x.type, x.value]));
  const date = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  if (Number(p.hour) < 9) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Game values from the object id (specs/seed-data.md): est_low = 100 × (3 + h mod 4), est_high = est_low + 200,
 *  start = est_high, step = the smallest of STEPS that reaches the floor (≈ max(60, 0.3 × est_low)) in ≤12 phrases. */
export function gameValues(id: number): { estLow: number; estHigh: number; start: number; step: number; floor: number } {
  const h = sha(String(id)).readUInt32BE(0);
  const estLow = 100 * (3 + (h % 4));
  const estHigh = estLow + 200;
  const start = estHigh;
  const rawFloor = Math.max(60, estLow * 0.3);
  for (const step of STEPS) {
    const k = Math.round((start - rawFloor) / step);
    const floor = start - k * step;
    if (k + 1 <= MAX_PHRASES && floor >= 10) return { estLow, estHigh, start, step, floor };
  }
  throw new Error(`no step reaches the floor for ${id}`);
}

/** Three lots per day from a fixed hash order of the pool, cycling, so no object repeats inside a 10-day window
 *  (30 objects / 3 per day). */
export function dailyLots(pool: PoolObject[], day: string): Lot[] {
  const order = [...pool].sort((a, b) => sha('order:' + a.id).compare(sha('order:' + b.id)));
  const dayIdx = Math.floor(Date.parse(day + 'T00:00:00Z') / 86400000);
  const per = 3, cycle = Math.floor(order.length / per);
  const k = ((dayIdx % cycle) + cycle) % cycle;
  return order.slice(k * per, k * per + per).map((obj, i) => ({ day, lotNo: i + 1, obj, ...gameValues(obj.id) }));
}

/** Seeded uniform in [0,1) from sha256(callSid + lotNo). */
export function seededU(callSid: string, lotNo: number): number {
  return sha(callSid + ':' + lotNo).readUInt32BE(0) / 2 ** 32;
}

export function ladderOf(start: number, step: number, floor: number): number[] {
  const out: number[] = [];
  for (let p = start; p >= floor; p -= step) out.push(p);
  return out;
}

/** The round plan for a lot on a call. Lot 1 of a caller's FIRST call is a teaching lot: room = floor and the ladder is
 *  capped at 6 phrases (start = floor + 5 steps), so a first-time caller gets the whole clock and a short wait. */
export function roundPlan(lot: Lot, callSid: string, teaching: boolean, roomOverride?: number): RoundPlan {
  const roomBidder = ROOM_BIDDERS[(lot.lotNo - 1) % ROOM_BIDDERS.length];
  if (teaching) {
    const start = Math.min(lot.start, lot.floor + (TEACHING_PHRASES - 1) * lot.step);
    return { lot: { ...lot, start }, ladder: ladderOf(start, lot.step, lot.floor), roomPrice: roomOverride ?? lot.floor, teaching, roomBidder };
  }
  const ladder = ladderOf(lot.start, lot.step, lot.floor);
  const u = 0.45 + 0.4 * seededU(callSid, lot.lotNo);
  const raw = lot.estLow * u;
  // Round to a ladder price, never below the floor.
  const room = roomOverride ?? ladder.reduce((best, p) => (Math.abs(p - raw) < Math.abs(best - raw) ? p : best), ladder[0]);
  return { lot, ladder, roomPrice: Math.max(lot.floor, Math.min(room, lot.start)), teaching, roomBidder };
}

export interface DemoSeedLot { id: number; start: number; step: number; floor: number; room: number; estLow?: number; estHigh?: number }

/** The demo seed (data/demo-seed.json): fixed lots, starts and room reserves, applied only to allow-listed callers. */
export function demoLots(pool: PoolObject[], seed: DemoSeedLot[], day: string): { lots: Lot[]; rooms: number[] } {
  const lots = seed.map((s, i) => {
    const obj = pool.find(o => o.id === s.id);
    if (!obj) throw new Error(`demo seed object ${s.id} not in pool`);
    const gv = gameValues(s.id);
    return { day, lotNo: i + 1, obj, estLow: s.estLow ?? gv.estLow, estHigh: s.estHigh ?? gv.estHigh, start: s.start, step: s.step, floor: s.floor };
  });
  return { lots, rooms: seed.map(s => s.room) };
}
