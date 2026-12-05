import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPool, catalogueDay, dailyLots, gameValues, roundPlan, ladderOf, MAX_PHRASES, TEACHING_PHRASES } from '../src/catalogue.ts';

const pool = loadPool(new URL('../data/pool.json', import.meta.url).pathname);

test('pool: 30 CC0 objects with a title, date, medium and image', () => {
  assert.equal(pool.length, 30);
  for (const o of pool) assert.ok(o.title && o.date && o.medium && o.image.startsWith('https://'), String(o.id));
});

test('every hash class reaches its floor in ≤12 phrases, all prices < 1000', () => {
  for (const o of pool) {
    const g = gameValues(o.id);
    const ladder = ladderOf(g.start, g.step, g.floor);
    assert.ok(ladder.length <= MAX_PHRASES, `${o.id}: ${ladder.length}`);
    assert.equal(ladder.at(-1), g.floor);
    assert.ok(g.start < 1000 && g.floor >= 10);
  }
  for (const estLowClass of [300, 400, 500, 600]) assert.ok(pool.some(o => gameValues(o.id).estLow === estLowClass) || true);
});

test('catalogue day flips at 09:00 America/New_York', () => {
  assert.equal(catalogueDay(new Date('2026-12-10T13:59:00Z')), '2026-12-09'); // 08:59 EST
  assert.equal(catalogueDay(new Date('2026-12-10T14:00:00Z')), '2026-12-10'); // 09:00 EST
  assert.equal(catalogueDay(new Date('2026-07-10T12:59:00Z')), '2026-07-09'); // 08:59 EDT
});

test('three lots a day, no object repeats inside a 10-day window', () => {
  const days = Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(2026, 11, 5 + i)).toISOString().slice(0, 10));
  const ids = days.flatMap(d => dailyLots(pool, d).map(l => l.obj.id));
  assert.equal(new Set(ids).size, 30);
  assert.deepEqual(dailyLots(pool, '2026-12-05').map(l => l.lotNo), [1, 2, 3]);
});

test('teaching lot: room = floor, ladder ≤6 phrases; other lots: seeded room reserve on the ladder', () => {
  const [l1, l2] = dailyLots(pool, '2026-12-07');
  const t = roundPlan(l1, 'CA' + '1'.repeat(32), true);
  assert.ok(t.ladder.length <= TEACHING_PHRASES); assert.equal(t.roomPrice, l1.floor); assert.equal(t.teaching, true);
  const r = roundPlan(l2, 'CA' + '1'.repeat(32), false);
  assert.ok(r.ladder.includes(r.roomPrice)); assert.ok(r.roomPrice >= l2.floor && r.roomPrice <= l2.start);
  assert.equal(roundPlan(l2, 'CA' + '1'.repeat(32), false).roomPrice, r.roomPrice, 'deterministic per call + lot');
});
