import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RelaySession, PUBLIC_PLAN, probePlan, LINES, type Timers } from '../src/relay.ts';
import { SessionLog } from '../src/sessionlog.ts';

/** Deterministic timers: advance(ms) runs everything due, in order. */
function fakeTimers() {
  let now = 0; let id = 0; const q = new Map<number, { at: number; fn: () => void }>();
  const t: Timers & { advance(ms: number): void } = {
    now: () => now,
    set: (fn, ms) => { q.set(++id, { at: now + ms, fn }); return id; },
    clear: h => { q.delete(h as number); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...q.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        q.delete(due[0]); now = due[1].at; due[1].fn();
      }
      now = end;
    },
  };
  return t;
}
function harness(plan = PUBLIC_PLAN) {
  const out: Record<string, unknown>[] = []; const timers = fakeTimers();
  const log = new SessionLog(null, 'test');
  const s = new RelaySession(plan, { send: m => { out.push(m); } }, log, timers);
  const texts = () => out.filter(m => m.type === 'text').map(m => String(m.token));
  return { s, out, timers, log, texts };
}

const TIMER_PLAN = { ...PUBLIC_PLAN, pacing: 'timer' as const, cadenceMs: 1500 };
const played = (value: string) => ({ type: 'info', name: 'tokensPlayed', value });

test('timer pacing (P0c): after the greeting the clock chants code-spelled prices at 1.5 s, one phrase per send', () => {
  const h = harness(TIMER_PLAN); h.s.begin();
  h.timers.advance(PUBLIC_PLAN.greetingFallbackMs - 1); assert.equal(h.out.length, 0, 'nothing talks over the greeting');
  h.timers.advance(1); assert.equal(h.texts()[0], LINES.testLot);
  h.timers.advance(1500); assert.equal(h.texts()[1], 'Now at three hundred, who will take it? ');
  h.timers.advance(1499); assert.equal(h.texts().length, 2, 'never more than one phrase queued');
  h.timers.advance(1); assert.equal(h.texts()[2], 'Now at two sixty, who will take it? ');
  const clock = h.out.filter(m => String(m.token).startsWith('Now at'));
  assert.ok(clock.every(m => m.interruptible === true && m.preemptible === false && m.last === true));
});

test('played pacing: the next price is sent only after ConversationRelay reports the previous phrase played', () => {
  const h = harness(); h.s.begin();
  h.s.onMessage({ type: 'info', name: 'agentSpeaking', value: 'off' });
  assert.equal(h.texts()[0], LINES.testLot, 'greeting ended by the measured agentSpeaking-off shape');
  h.timers.advance(3000); assert.equal(h.texts().length, 1, 'no price while the intro is still playing');
  h.s.onMessage(played('Lot one is a test lot from the house.'));
  h.timers.advance(10); assert.equal(h.texts().length, 1, 'a non-final sentence does not release the clock');
  h.s.onMessage(played(' The clock starts at three hundred.'));
  h.timers.advance(0); assert.equal(h.texts()[1], 'Now at three hundred, who will take it? ');
  h.s.onMessage(played('Now at three hundred, who will take it?'));
  h.timers.advance(999); assert.equal(h.texts().length, 2, 'minimum cadence respected');
  h.timers.advance(1); assert.equal(h.texts()[2], 'Now at two sixty, who will take it? ');
  h.s.onMessage(played('Now at three hundred, who will take it?'));
  h.timers.advance(2000); assert.equal(h.texts().length, 3, 'a stale tokensPlayed does not advance the clock');
  assert.ok(h.log.rows.some(r => r.k === 'phrase-played'));
});

test('played pacing falls back to a timer (logged) if tokensPlayed never arrives', () => {
  const h = harness(); h.s.begin(); h.timers.advance(PUBLIC_PLAN.greetingFallbackMs);
  h.timers.advance(PUBLIC_PLAN.playedFallbackMs - 1); assert.equal(h.texts().length, 1);
  h.timers.advance(1); assert.equal(h.texts().length, 2);
  assert.ok(h.log.rows.some(r => r.k === 'pace-fallback'));
});

test('no bid: the clock reaches the floor in ≤12 phrases, says so, closes, then ends with JSON-string handoffData', () => {
  const h = harness(); h.s.begin(); h.timers.advance(60000);
  const prices = h.texts().filter(t => t.startsWith('Now at'));
  assert.equal(prices.length, 7); assert.ok(prices.length <= 12);
  assert.equal(prices.at(-1), 'Now at sixty, who will take it? ');
  assert.ok(h.texts().includes(LINES.passed)); assert.ok(h.texts().includes(LINES.close));
  const end = h.out.find(m => m.type === 'end')!;
  assert.equal(typeof end.handoffData, 'string');
  assert.equal(JSON.parse(String(end.handoffData)).reason, 'test-sale-complete');
});

test('interrupt mid-clock freezes it: no further price is sent, the evidence is logged', () => {
  const h = harness(TIMER_PLAN); h.s.begin(); h.timers.advance(PUBLIC_PLAN.greetingFallbackMs + 1500 * 3);
  const before = h.texts().filter(t => t.startsWith('Now at')).length;
  h.s.onMessage({ type: 'interrupt', utteranceUntilInterrupt: 'Lot one is a test lot. Now at three hundred, who will take it? Now at two six', durationUntilInterruptMs: 3100 });
  h.timers.advance(10000);
  assert.equal(h.texts().filter(t => t.startsWith('Now at')).length, before, 'clock frozen');
  assert.ok(h.texts().includes(LINES.stopped));
  const f = h.log.rows.find(r => r.k === 'freeze')!;
  assert.equal(f.src, 'interrupt'); assert.equal(f.durationUntilInterruptMs, 3100); assert.equal(f.lastSentPrice, 220);
});

test('keypad bid during the clock freezes it; a second input is logged but changes nothing', () => {
  const h = harness(TIMER_PLAN); h.s.begin(); h.timers.advance(PUBLIC_PLAN.greetingFallbackMs + 1500 * 2);
  h.s.onMessage({ type: 'dtmf', digit: '5' }); h.s.onMessage({ type: 'interrupt', utteranceUntilInterrupt: 'x' });
  assert.equal(h.log.rows.filter(r => r.k === 'freeze').length, 1);
  assert.equal(h.log.rows.filter(r => r.k === 'in-interrupt').length, 1, 'raw interrupt still logged (P1a item 4)');
});

test('input outside the clock never freezes anything', () => {
  const h = harness(); h.s.begin();
  h.s.onMessage({ type: 'dtmf', digit: '1' }); h.s.onMessage({ type: 'interrupt', utteranceUntilInterrupt: 'Telephone' });
  assert.equal(h.log.rows.filter(r => r.k === 'freeze').length, 0);
});

test('probe: the first DTMF is the sync anchor, rounds run on a fixed schedule, later DTMFs are bids', () => {
  const plan = probePlan(2); const h = harness(plan); h.s.begin();
  h.s.onMessage({ type: 'dtmf', digit: '9' });
  assert.ok(h.log.rows.some(r => r.k === 'sync-anchor' && r.src === 'dtmf'));
  h.timers.advance(plan.leadMs); assert.equal(h.texts()[0], 'Lot one. ');
  h.s.onMessage(played('Lot one.')); h.timers.advance(1000);
  assert.equal(h.texts()[1], 'Now at five hundred, who will take it? ');
  h.s.onMessage({ type: 'dtmf', digit: '1' });
  h.timers.advance(400); assert.ok(h.texts().includes(LINES.stopped));
  h.timers.advance(plan.periodMs); assert.ok(h.texts().includes('Lot two. '));
  h.timers.advance(60000); assert.ok(h.out.some(m => m.type === 'end'));
});

test('dispose cancels every timer', () => {
  const h = harness(); h.s.begin(); h.s.dispose(); h.timers.advance(60000);
  assert.equal(h.out.length, 0);
});
