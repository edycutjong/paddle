import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, callerHash } from '../src/store.ts';

const round = (callSid: string, lotNo: number, outcome: 'sold_caller' | 'sold_room') => ({ callSid, day: '2026-12-05', lotNo, objectId: 1,
  outcome, hammerPrice: 180, roomPrice: 100, heardText: 'Now at one-eigh', durationUntilInterruptMs: 900, rule: 'A2+tie', ambiguous: true,
  bidChannel: 'voice', bidText: 'Mine!', sentPrice: 180, sentLog: [], tRoundStart: 0, tInterrupt: 1, tBid: 2, tSold: 3, teaching: false });

test('a caller keeps the same paddle across calls, and a second call hears the record', () => {
  const s = new Store(':memory:');
  const h = callerHash('k', '+15550001111');
  const a = s.touchCaller(h, 'pstn');
  assert.equal(a.returning, false); assert.ok(a.paddleNo >= 100 && a.paddleNo <= 999);
  s.startCall('CA1', a.id, 'baseline');
  assert.equal(s.writeRound(round('CA1', 1, 'sold_caller')), true);
  const b = s.touchCaller(h, 'pstn');
  assert.equal(b.paddleNo, a.paddleNo); assert.equal(b.returning, true); assert.equal(b.lotsWon, 1); assert.equal(b.calls, 2);
  assert.notEqual(s.touchCaller(callerHash('k', '+15550002222'), 'pstn').paddleNo, a.paddleNo);
});

test('exactly one outcome per round: a second write for the same call + lot is refused', () => {
  const s = new Store(':memory:');
  const c = s.touchCaller('h', 'browser'); s.startCall('CA2', c.id, 'baseline');
  assert.equal(s.writeRound(round('CA2', 1, 'sold_caller')), true);
  assert.equal(s.writeRound(round('CA2', 1, 'sold_room')), false);
  assert.equal(s.rounds('CA2').length, 1);
});

test('no raw phone number is stored', () => {
  const s = new Store(':memory:');
  s.touchCaller(callerHash('secret', '+15550001111'), 'pstn');
  const dump = JSON.stringify(s.db.prepare('SELECT * FROM callers').all());
  assert.equal(dump.includes('5550001111'), false);
});
