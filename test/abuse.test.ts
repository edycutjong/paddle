// The abuse guard: per-caller limits, concurrency, split minute budgets, balance floor, kill switch, /token limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { Guard, DEFAULT_GUARD, type Bucket } from '../src/abuse.ts';

function setup(opts: { now?: number; cfg?: Partial<typeof DEFAULT_GUARD> } = {}) {
  const store = new Store(':memory:');
  const clock = { t: opts.now ?? Date.UTC(2026, 11, 20, 15, 0, 0) };
  const guard = new Guard(store, { ...DEFAULT_GUARD, ...opts.cfg }, { killedByEnv: false }, () => clock.t);
  let n = 0;
  /** A call for `hash`, started `agoMs` ago, lasting `durMs` (null = still open). */
  const call = (hash: string, agoMs: number, durMs: number | null, bucket: Bucket = 'public', cohort: string | null = null) => {
    const c = store.touchCaller(hash, 'pstn', cohort);
    const sid = 'CA' + String(++n).padStart(32, '0');
    store.startCall(sid, c.id, 'baseline', bucket);
    const start = clock.t - agoMs;
    store.db.prepare('UPDATE calls SET started_at = ?, ended_at = ? WHERE call_sid = ?')
      .run(new Date(start).toISOString(), durMs === null ? null : new Date(start + durMs).toISOString(), sid);
    return sid;
  };
  const admit = (hash: string, o: { exempt?: boolean; bucket?: Bucket } = {}) =>
    guard.admit({ hash, callSid: null, exempt: o.exempt ?? false, bucket: o.bucket ?? 'public' });
  return { store, guard, clock, call, admit };
}

test('a caller gets 3 calls per hour and 8 per day, then the paddle line', () => {
  const { call, admit } = setup();
  for (let i = 0; i < 3; i++) call('h1', (i + 1) * 60_000, 30_000);
  const v = admit('h1');
  assert.equal(v.ok, false); assert.equal(v.ok === false && v.reason, 'caller');
  assert.match(v.ok === false ? v.line : '', /paddle for today/);
  assert.equal(admit('someone-else').ok, true);
  // 3 calls an hour apart are fine for the hourly rule but the 9th in 24 h trips the daily one
  const s2 = setup();
  for (let i = 0; i < 8; i++) s2.call('h2', (i + 1) * 2 * 3600_000 / 2 + 3_700_000, 30_000);
  assert.equal(s2.admit('h2').ok, false);
});

test('judging window: 6 per hour and 20 per day for every caller, and 3 concurrent', () => {
  const { call, admit } = setup({ now: Date.UTC(2027, 1, 10, 18, 0, 0) });
  for (let i = 0; i < 5; i++) call('j1', (i + 1) * 60_000, 20_000);
  assert.equal(admit('j1').ok, true);
  call('j1', 6 * 60_000, 20_000);
  assert.equal(admit('j1').ok, false);
  const s = setup({ now: Date.UTC(2027, 1, 10, 18, 0, 0) });
  s.call('a', 30_000, null); s.call('b', 20_000, null);
  assert.equal(s.admit('c').ok, true);              // 2 open < 3
  s.call('c', 10_000, null);
  const v = s.admit('d'); assert.equal(v.ok === false && v.reason, 'busy');
});

test('two concurrent calls max outside the judging window; an old unfinished row does not hold a line', () => {
  const { call, admit } = setup();
  call('a', 30_000, null); call('b', 20_000, null);
  const v = admit('c'); assert.equal(v.ok === false && v.reason, 'busy');
  assert.match(v.ok === false ? v.line : '', /All lines are busy/);
  const s = setup(); s.call('a', 20 * 60_000, null); s.call('b', 25 * 60_000, null); // never recorded an end (restart): past the hard cap
  assert.equal(s.admit('c').ok, true);
});

test('minute budgets are per bucket: the public bucket cannot consume the judge reservation', () => {
  const { call, admit, guard } = setup();
  // 30 public minutes spent (billed per started minute: ten 2:10 calls = 3 min each)
  for (let i = 0; i < 10; i++) call('p' + i, (i + 1) * 70_000 * 10, 130_000, 'public');
  assert.equal(guard.minutesUsed('public'), 30);
  const v = admit('fresh', { bucket: 'public' });
  assert.equal(v.ok === false && v.reason, 'budget');
  assert.match(v.ok === false ? v.line : '', /line budget is spent/);
  assert.equal(admit('fresh', { bucket: 'judge' }).ok, true);   // judge bucket untouched
});

test('bench and builder (exempt) calls skip the limits and are not counted in the budgets', () => {
  const { call, admit, guard } = setup();
  for (let i = 0; i < 6; i++) call('bench', (i + 1) * 60_000, 200_000, 'public', 'bench');
  assert.equal(guard.minutesUsed('public'), 0);
  assert.equal(admit('bench', { exempt: true }).ok, true);
});

test('the balance floor and the kill switch close the house; recovering the balance reopens it', () => {
  const { guard, admit } = setup();
  assert.equal(guard.closed(), null);
  guard.setBalance(2.99);
  assert.equal(guard.closed(), 'balance');
  const v = admit('x'); assert.equal(v.ok === false && v.reason, 'closed');
  assert.equal(admit('bench', { exempt: true }).ok, false, 'exempt callers are stopped by the floor too');
  guard.setBalance(3.5); assert.equal(guard.closed(), null);
  guard.setKilled(true); assert.equal(guard.closed(), 'kill');
  guard.setKilled(false);
  assert.equal(guard.closed(), null);
  assert.equal(guard.balanceUsd, 3.5);
});

test('an unreadable balance (null) never closes the house by itself', () => {
  const { guard } = setup();
  guard.setBalance(null);
  assert.equal(guard.closed(), null);
});

test('the env kill switch survives: killedByEnv closes regardless of the runtime flag', () => {
  const store = new Store(':memory:');
  const g = new Guard(store, DEFAULT_GUARD, { killedByEnv: true });
  g.setKilled(false);
  assert.equal(g.closed(), 'kill');
});

test('/token: 20 per hour per IP, 80 per day overall, exempt skips; judging raises the per-IP cap to 40', () => {
  const { guard, clock } = setup();
  for (let i = 0; i < 20; i++) assert.equal(guard.token('1.2.3.4', false).ok, true);
  const r = guard.token('1.2.3.4', false);
  assert.equal(r.ok, false); assert.ok(!r.ok && r.retryAfterS > 0 && r.why === 'ip');
  assert.equal(guard.token('1.2.3.4', true).ok, true);
  assert.equal(guard.token('5.6.7.8', false).ok, true);
  clock.t += 3600_001;
  assert.equal(guard.token('1.2.3.4', false).ok, true);
  const j = setup({ now: Date.UTC(2027, 1, 10, 18, 0, 0) });
  for (let i = 0; i < 40; i++) assert.equal(j.guard.token('9.9.9.9', false).ok, true);
  assert.equal(j.guard.token('9.9.9.9', false).ok, false);
  // global daily cap
  const d = setup({ cfg: { tokenPerDay: 5, tokenPerIpHour: 100 } });
  for (let i = 0; i < 5; i++) assert.equal(d.guard.token('10.0.0.' + i, false).ok, true);
  const x = d.guard.token('10.0.0.99', false); assert.ok(!x.ok && x.why === 'day');
});

test('judging total cap (when set) closes both buckets with the budget line', () => {
  const { call, admit } = setup({ now: Date.UTC(2027, 1, 10, 18, 0, 0), cfg: { judgingTotalMinutes: 5 } });
  call('a', 3600_000, 130_000, 'judge'); call('b', 7200_000, 130_000, 'public'); // 3 + 3 = 6 minutes
  const v = admit('z', { bucket: 'judge' }); assert.equal(v.ok === false && v.reason, 'budget');
});
