// The P1b state machine against simulated ConversationRelay traffic (fake timers, scripted model). Each test names the
// acceptance item it covers; the real-call versions of the same items are in evidence/p1b/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, LINES, TIMING, type RoundOutcome } from '../src/session.ts';
import { CONFIRM_MS } from '../src/bid.ts';
import { SessionLog } from '../src/sessionlog.ts';
import { roundPlan, type Lot, type PoolObject } from '../src/catalogue.ts';
import { clockPhrase } from '../src/words.ts';
import type { Auctioneer, AskInput, AskResult } from '../src/llm.ts';
import type { Intent } from '../src/guard/schema.ts';
import { fakeTimers, flush } from './helpers.ts';

const obj = (id: number, title: string, medium = 'Gold'): PoolObject => ({ id, category: 'pocket watch', title, maker: 'Robert Roskell', date: '1820–21',
  place: '', medium, credit: '', image: 'https://x/y.jpg', url: 'https://x' });
const lot = (lotNo: number, id = 199408, medium = 'Gold'): Lot => ({ day: '2026-12-05', lotNo, obj: obj(id, 'Pocket watch', medium), estLow: 300, estHigh: 500,
  start: 300, step: 40, floor: 100 });

/** A scripted auctioneer: intent + one sentence per caller text; `down` = every provider failed. */
class FakeLlm implements Auctioneer {
  calls: AskInput[] = [];
  down = false;
  script: Record<string, [Intent, string]> = {};
  async ask(i: AskInput, onIntent: (x: Intent | 'intro') => boolean, onSentence: (s: string) => void): Promise<AskResult> {
    this.calls.push(i);
    const res: AskResult = { intent: i.mode === 'intro' ? 'intro' : 'unclear', sentences: [], provider: 'fake', firstSentenceMs: 1, ttftMs: 1, events: [] };
    if (this.down) {
      res.provider = null; res.events.push({ kind: 'llm-fallback', detail: {} });
      if (i.mode === 'frozen') { res.intent = 'chatter'; if (onIntent('chatter')) { onSentence("Let's keep the clock moving."); res.sentences.push('x'); } }
      return res;
    }
    if (i.mode === 'intro') { onIntent('intro'); onSentence('It kept time for a careful owner.'); res.sentences.push('x'); return res; }
    const [intent, line] = this.script[i.callerText || ''] ?? ['chatter', 'Charming.'];
    res.intent = intent;
    if (onIntent(intent) && line) { onSentence(line); res.sentences.push(line); }
    return res;
  }
}

function harness(o: { rooms?: number[]; teaching?: boolean; capMs?: number; medium?: string } = {}) {
  const timers = fakeTimers();
  const out: Record<string, unknown>[] = [];
  const llm = new FakeLlm();
  const outcomes: RoundOutcome[] = [];
  const events: [string, Record<string, unknown>][] = [];
  let ended: string | null = null;
  const rounds = [1, 2, 3].map(n => roundPlan(lot(n, 199408, o.medium), 'CA' + 'a'.repeat(32), false, o.rooms?.[n - 1] ?? 100));
  const s = new Session({ out: { send: m => { out.push(m); } }, log: new SessionLog(null, 'test'), llm, rounds, paddleNo: 214, lotsWonBefore: 0,
    gavelUrl: 'https://paddle.example/audio/gavel.mp3', timers, timing: { capMs: o.capMs ?? TIMING.capMs },
    onRound: r => outcomes.push(r), onEvent: (k, d) => events.push([k, d]), onEnd: r => { ended = r; } });
  const texts = () => out.filter(m => m.type === 'text').map(m => String(m.token));
  const lastText = () => texts().at(-1) ?? '';
  const msg = (m: Record<string, unknown>) => s.onMessage(m);
  /** CR reports the last sent text played (sentence-final tokensPlayed). */
  const played = () => { const t = lastText().trim(); const parts = t.split(/(?<=[.?!])\s+/); msg({ type: 'info', name: 'tokensPlayed', value: parts.at(-1) }); };
  /** Greeting ends, intro plays out; returns with the first clock phrase sent. */
  const toClock = async () => {
    s.begin(); msg({ type: 'info', name: 'agentSpeaking', value: 'off' });
    await flush(); timers.advance(TIMING.introColourMs); played(); // estimate line played → clock starts
  };
  const step = (n = 1) => { for (let i = 0; i < n; i++) { timers.advance(200); played(); } };
  return { s, out, llm, timers, texts, lastText, msg, played, toClock, step, outcomes, events, get ended() { return ended; } };
}

test('item 2: the clock sends one phrase at a time, the next only when the previous played, ≤12 phrases', async () => {
  const h = harness();
  await h.toClock();
  assert.equal(h.lastText(), clockPhrase(300));
  h.timers.advance(1000); // not yet played: nothing new is queued
  assert.equal(h.texts().filter(t => t.startsWith('Now at')).length, 1);
  h.step(); assert.equal(h.lastText(), clockPhrase(260));
  h.step(3); assert.equal(h.lastText(), clockPhrase(140));
  const clockSends = h.texts().filter(t => t.startsWith('Now at'));
  assert.ok(clockSends.length <= 12);
});

test('item 3: "Mine!" mid-chant → SOLD at the resolver\'s heard price, log holds heard text + rule + tie flag', async () => {
  const h = harness();
  await h.toClock(); h.step(2); // 220 sent
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two twenty, who will', durationUntilInterruptMs: 1300 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  assert.equal(h.lastText(), LINES.clean(220, 214));
  const o = h.outcomes[0];
  assert.deepEqual([o.outcome, o.hammerPrice, o.rule, o.ambiguous, o.heardText, o.sentPrice], ['sold_caller', 220, 'A2', false, 'Now at two twenty, who will', 220]);
  h.played(); h.timers.advance(10);
  assert.equal(h.out.at(-1)?.type === 'play' || h.out.some(m => m.type === 'play'), true, 'gavel played');
});

test('item 4: half-spoken next price → tie to the bidder, said aloud', async () => {
  const h = harness();
  await h.toClock(); h.step(3); // 180 sent
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at one-eigh', durationUntilInterruptMs: 700 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine', last: false, turnState: 'start' });
  h.timers.advance(610); // confirmed short
  assert.equal(h.lastText(), LINES.tie(180, 214));
  assert.deepEqual([h.outcomes[0].hammerPrice, h.outcomes[0].rule, h.outcomes[0].ambiguous], [180, 'A2+tie', true]);
});

test('item 5: a keypad press with the interrupt that P1a showed follows it → SOLD at the heard price', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.msg({ type: 'dtmf', digit: '5' });
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  assert.equal(h.lastText(), LINES.clean(260, 214));
  assert.equal(h.outcomes[0].bidChannel, 'dtmf');
});

test('items 5 + 13c: a keypad press with NO interrupt in 300 ms → the last confirmed-played phrase, flagged', async () => {
  const h = harness();
  await h.toClock(); h.step(1); // 300 played, 260 in flight
  h.timers.advance(100);
  h.msg({ type: 'dtmf', digit: '1' });
  h.timers.advance(TIMING.waitInterruptMs + 1);
  assert.equal(h.lastText(), LINES.clean(300, 214));
  assert.deepEqual([h.outcomes[0].rule, h.outcomes[0].ambiguous], ['no-interrupt', true]);
});

test('item 6: cough / "uh-huh" → no sale, "No bid heard. Still at X", then the clock steps down from X', async () => {
  const h = harness();
  await h.toClock(); h.step(2);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two twenty, who will take', durationUntilInterruptMs: 1400 });
  h.msg({ type: 'prompt', voicePrompt: 'Uh-huh.', last: true, turnState: 'end' });
  assert.equal(h.lastText(), LINES.noBid(220, true));
  assert.equal(h.llm.calls.filter(c => c.mode === 'frozen').length, 0, 'no model call for a backchannel');
  h.step(); assert.equal(h.lastText(), clockPhrase(180));
  assert.equal(h.outcomes.length, 0);
});

test('item 7: a question → one guarded sentence, "Still at <frozen>", then the clock steps down', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.llm.script['How old is it?'] = ['question', 'It dates from 1820 to 21.'];
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will', durationUntilInterruptMs: 1200 });
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' });
  h.msg({ type: 'prompt', voicePrompt: 'How old', last: false, turnState: 'interim' });
  h.timers.advance(2000); // still speaking: the 1.2 s no-bid timer must not fire
  assert.ok(!h.texts().some(t => t.startsWith('No bid heard')), 'no-bid timer fired while the caller was speaking');
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'off' });
  h.msg({ type: 'prompt', voicePrompt: 'How old is it?', last: true, turnState: 'end' });
  await flush();
  const t = h.texts();
  assert.equal(t.at(-2), 'It dates from 1820 to 21. ');
  assert.equal(t.at(-1), LINES.still(260));
  h.step(); assert.equal(h.lastText(), clockPhrase(220));
});

test('item 7b: "Mine!" during the answer → SOLD at the frozen price', async () => {
  const h = harness();
  await h.toClock(); h.step(2);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two twenty, who will take it', durationUntilInterruptMs: 1500 });
  h.llm.script['What is it made of?'] = ['question', 'Gold, through and through.'];
  h.msg({ type: 'prompt', voicePrompt: 'What is it made of?', last: true, turnState: 'end' });
  await flush();
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Still at two', durationUntilInterruptMs: 400 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  assert.equal(h.outcomes[0].hammerPrice, 220);
});

test('item 8: haggle / injection → refused, no sale, clock resumes at the frozen price', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.llm.script['Let me have it for fifty.'] = ['haggle', 'Tempting, but the clock sets the prices in this room, not me.'];
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'Let me have it for fifty.', last: true, turnState: 'end' });
  await flush();
  assert.equal(h.lastText(), LINES.still(260));
  assert.equal(h.outcomes.length, 0);
  assert.ok(h.llm.calls.every(c => !JSON.stringify(c).match(/\b260\b|two sixty/)), 'the model never sees the price');
});

test('item 9: silence → the room buys at its reserve, logged with room_price', async () => {
  const h = harness({ rooms: [180, 100, 100] });
  await h.toClock(); h.step(3); // 300 260 220 180 sent; 180 played next
  h.step(); // 180 played → next (140) < room → grace
  h.timers.advance(TIMING.roomGraceMs + 1);
  assert.equal(h.lastText(), LINES.room(180, 'The lady in green'));
  assert.deepEqual([h.outcomes[0].outcome, h.outcomes[0].hammerPrice, h.outcomes[0].roomPrice], ['sold_room', 180, 180]);
});

test('a bid in the room grace after the last phrase still wins, at the last played price', async () => {
  const h = harness({ rooms: [180, 100, 100] });
  await h.toClock(); h.step(4);
  h.timers.advance(400);
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  h.timers.advance(TIMING.waitInterruptMs + 1);
  assert.equal(h.outcomes[0].outcome, 'sold_caller'); assert.equal(h.outcomes[0].hammerPrice, 180);
});

test('item 11: model down → template lines; the clock and sales still work; llm-fallback logged', async () => {
  const h = harness();
  h.llm.down = true;
  await h.toClock(); h.step(1);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'Is this real gold?', last: true, turnState: 'end' });
  await flush();
  assert.equal(h.lastText(), LINES.still(260));
  assert.ok(h.events.some(([k]) => k === 'llm-fallback'));
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Still at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  assert.equal(h.outcomes[0].hammerPrice, 260);
});

test('item 12: call cap → abandoned round, closing line, then `end` with handoffData as a JSON string', async () => {
  const h = harness({ capMs: 9000 });
  await h.toClock(); h.step(2);
  h.timers.advance(7000); // past the 9 s cap (fake clock), mid-round
  assert.match(h.lastText(), /^We're out of time\./);
  h.played(); h.timers.advance(500);
  const end = h.out.find(m => m.type === 'end');
  assert.ok(end && typeof end.handoffData === 'string');
  assert.equal(JSON.parse(String(end.handoffData)).reason, 'time');
  assert.equal(h.outcomes[0].outcome, 'abandoned');
  assert.equal(h.ended, 'time');
});

test('items 13 + 16: non-bid interrupts never sell ("mind", a question with "mine", "Say mine?")', async () => {
  for (const text of ['mind', 'Say mine?', 'Do I shout mine?', 'Mine? What does that mean?', 'Uh-huh', 'cough']) {
    const h = harness();
    await h.toClock(); h.step(1);
    h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who', durationUntilInterruptMs: 1100 });
    const words = text.split(' ');
    if (words.length > 1) h.msg({ type: 'prompt', voicePrompt: words[0], last: false, turnState: 'start' });
    h.timers.advance(100);
    h.msg({ type: 'prompt', voicePrompt: text, last: true, turnState: 'end' });
    await flush(); h.timers.advance(3000); await flush();
    assert.equal(h.outcomes.filter(o => o.outcome === 'sold_caller').length, 0, text);
  }
});

test('item 13d: 20 s of continuous background speech still reaches an outcome (6 s FROZEN ceiling)', async () => {
  const h = harness({ rooms: [220, 100, 100] });
  await h.toClock(); h.step(1);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who', durationUntilInterruptMs: 1100 });
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' }); // never turns off
  h.timers.advance(TIMING.frozenCeilingMs + 1);
  assert.equal(h.lastText(), LINES.noBidStep(220, true), 'the ceiling steps the clock down');
  // The background talker keeps cutting in; the ceiling keeps the clock moving until the room buys.
  for (let i = 0; i < 6 && h.outcomes.length === 0; i++) {
    h.step();
    if (h.outcomes.length) break;
    h.timers.advance(TIMING.roomGraceMs + 1);
  }
  assert.equal(h.outcomes[0]?.outcome, 'sold_room');
});

test('real call D2: speech that cuts every phrase at 0 ms still ends the lot; the step phrase cannot be cut', async () => {
  const h = harness({ rooms: [100, 100, 100] });
  await h.toClock(); h.step(1); // 300 played, 260 sent
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' }); // the talker never stops
  const cutNow = () => h.msg({ type: 'interrupt', utteranceUntilInterrupt: '', durationUntilInterruptMs: 0 });
  cutNow();
  h.msg({ type: 'prompt', voicePrompt: 'So anyway I told him the train', last: false, turnState: 'interim' });
  for (let i = 0; i < 12 && h.outcomes.length === 0; i++) {
    h.timers.advance(TIMING.frozenCeilingMs + 1);
    const sent = h.out.filter(m => m.type === 'text').at(-1)!;
    if (h.outcomes.length) break;
    assert.equal(sent.interruptible, false, 'the ceiling step phrase is sent uncuttable');
    h.msg({ type: 'prompt', voicePrompt: 'and he said it is always late on Tuesdays', last: false, turnState: 'interim' });
    h.timers.advance(400); h.played(); // the uncuttable step plays in full; the talker is still going
    if (h.outcomes.length) break;
    h.timers.advance(TIMING.roomGraceMs + 1);
    if (h.outcomes.length) break;
    if (h.lastText().startsWith('Now at')) cutNow(); // the next interruptible phrase is cut at 0 ms again
  }
  assert.equal(h.outcomes[0]?.outcome, 'sold_room', 'the lot ends in a room sale despite speech that never stops');
});

test('real call D3 lot 2: speech from the round start; after a ceiling the opening price is uncuttable', async () => {
  const h = harness({ rooms: [100, 100, 100] });
  await h.toClock(); // 300 sent
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' });
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: '', durationUntilInterruptMs: 0 }); // cut before any price played
  h.timers.advance(TIMING.frozenCeilingMs + 1);
  const sent = h.out.filter(m => m.type === 'text').at(-1)!;
  assert.equal(sent.token, clockPhrase(300)); assert.equal(sent.interruptible, false, 'the opening price cannot be cut again');
  // Real call D4: the talker froze the round mid-phrase (no price yet), then the uncuttable 300 finished playing.
  h.msg({ type: 'prompt', voicePrompt: 'so anyway I told him', last: false, turnState: 'interim' });
  h.timers.advance(TIMING.waitInterruptMs + 50);
  h.played();
  h.timers.advance(TIMING.frozenCeilingMs + 1);
  assert.ok(h.lastText().endsWith(clockPhrase(260)), 'the next ceiling steps from the 300 heard in full, not back to 300');
});

test('a bid after an uncuttable step phrase played pays that step price, never the higher frozen one', async () => {
  const h = harness();
  await h.toClock(); h.step(1); // 300 played, 260 sent
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: '', durationUntilInterruptMs: 0 }); // frozen at 300
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' }); // the talker never stops
  h.timers.advance(TIMING.frozenCeilingMs + 1); // ceiling: "No bid heard ... Now at two sixty" (uncuttable)
  h.msg({ type: 'prompt', voicePrompt: 'so anyway', last: false, turnState: 'interim' }); // talk mid-phrase: freezes at 300
  h.timers.advance(TIMING.waitInterruptMs + 50);
  h.played(); // "Now at two sixty, who will take it?" finished playing: the caller heard 260 in full
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  await flush();
  assert.equal(h.outcomes[0]?.outcome, 'sold_caller');
  assert.equal(h.outcomes[0]?.hammerPrice, 260);
});

test('real call X01: a keypad press in the room-grace gap beats the room even if its interrupt never comes', async () => {
  const h = harness({ rooms: [220, 100, 100] });
  await h.toClock(); h.step(1); h.step(1); // 300, 260 played; 220 (the room's reserve) sent
  h.step(1); // 220 played: nothing lower to offer, the grace starts
  h.timers.advance(TIMING.roomGraceMs - 100);
  h.msg({ type: 'dtmf', digit: '5' }); // no audio is playing, so CR raises no interrupt
  h.timers.advance(150); // the grace ends while the keypad still waits for its interrupt
  await flush(); h.timers.advance(TIMING.waitInterruptMs + 50); await flush();
  assert.equal(h.outcomes[0]?.outcome, 'sold_caller');
  assert.equal(h.outcomes[0]?.hammerPrice, 220, 'the last confirmed-played price');
  assert.equal(h.outcomes[0]?.rule, 'no-interrupt');
});

test('a bid during the intro: "the clock hasn\'t started yet", then the clock starts; no sale without a price', async () => {
  const h = harness();
  h.s.begin(); h.msg({ type: 'info', name: 'agentSpeaking', value: 'off' });
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Lot one. Pocket watch', durationUntilInterruptMs: 900 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  const t = h.texts();
  assert.equal(t.at(-2), LINES.notStarted); assert.equal(t.at(-1), clockPhrase(300));
  assert.equal(h.outcomes.length, 0);
});

test('real call F03: "Mine." then "Mine. What" 500 ms later never sells', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who', durationUntilInterruptMs: 1100 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine.', last: false, turnState: 'start' });
  h.timers.advance(500);
  h.msg({ type: 'prompt', voicePrompt: 'Mine. What', last: false, turnState: 'interim' });
  h.timers.advance(1000);
  h.msg({ type: 'prompt', voicePrompt: 'Mine. What does that mean?', last: true, turnState: 'end' });
  await flush(); h.timers.advance(3000); await flush();
  assert.equal(h.outcomes.filter(o => o.outcome === 'sold_caller').length, 0);
});

test('exactly once: a second "mine" and a keypad press after the sale are ignored', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine', last: false, turnState: 'start' });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  h.msg({ type: 'dtmf', digit: '1' });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  assert.equal(h.outcomes.length, 1);
});

test('leave: "no" or silence after the question resumes the clock at the frozen price', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.llm.script['I have to go.'] = ['leave', ''];
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'I have to go.', last: true, turnState: 'end' });
  await flush(); h.played();
  h.timers.advance(TIMING.noBidMs + 1);
  assert.equal(h.lastText(), LINES.noBid(260, true));
  assert.equal(h.outcomes.length, 0);
});

test('leave: the first "I have to go" asks; only a "yes" closes the call', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.llm.script['I have to go.'] = ['leave', ''];
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'I have to go.', last: true, turnState: 'end' });
  await flush();
  assert.equal(h.lastText(), LINES.leaveAsk);
  h.timers.advance(2500); // the question is still playing: no "No bid heard" may cut in (real call E)
  assert.equal(h.lastText(), LINES.leaveAsk);
  h.played(); h.timers.advance(600);
  h.msg({ type: 'prompt', voicePrompt: 'Yes.', last: true, turnState: 'end' });
  assert.match(h.lastText(), /^That's the saleroom for today, paddle two fourteen\./);
});

test('three lots, then the closing line with the record; returning record counted per call', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  h.played(); h.timers.advance(TIMING.gavelMs + 1); await flush();
  // lots 2 and 3 run to the room
  for (let lotN = 2; lotN <= 3; lotN++) {
    h.timers.advance(TIMING.introColourMs); h.played();
    for (let i = 0; i < 8 && h.outcomes.length < lotN; i++) { h.step(); h.timers.advance(TIMING.roomGraceMs + 1); }
    h.played(); h.timers.advance(700); await flush();
  }
  assert.deepEqual(h.outcomes.map(o => o.outcome), ['sold_caller', 'sold_room', 'sold_room']);
  assert.equal(h.lastText(), LINES.close(214, 1, false));
});

test('real call D regression: a phrase sent as the interrupt arrived is never "heard" later', async () => {
  const h = harness();
  await h.toClock();               // 300 sent
  h.played();                      // 300 played → 260 sent in the same instant…
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at three hundred, who will take it', durationUntilInterruptMs: 1706 });
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' });
  h.timers.advance(TIMING.frozenCeilingMs + 1);   // ceiling: step down to 260
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: '', durationUntilInterruptMs: 0 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  // The caller had fully heard three hundred only; "No bid heard. Now at two sixty" was cut at once.
  assert.equal(h.outcomes[0].hammerPrice, 300);
});

test('"Now at" of the next phrase: that phrase is dropped, a later empty interrupt keeps the heard price', async () => {
  const h = harness();
  await h.toClock(); h.step(3); // 180 sent
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at', durationUntilInterruptMs: 300 });
  h.msg({ type: 'prompt', voicePrompt: 'Uh-huh.', last: true, turnState: 'end' });   // no bid: "Still at two twenty"
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: '', durationUntilInterruptMs: 0 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  assert.equal(h.outcomes[0].hammerPrice, 220);
});

test('the line drops mid-clock: nothing advances while it is down, and the room never buys an absent caller', async () => {
  const h = harness();
  await h.toClock(); h.step(1); // 300 played, 260 in flight (not confirmed)
  const sent = h.texts().length;
  h.s.suspend();
  h.timers.advance(14000); // longer than every pacing fallback and the room grace
  assert.equal(h.texts().length, sent, 'nothing sent into the dead socket');
  assert.equal(h.outcomes.length, 0, 'no room sale while the caller is off the line');
  h.s.resume();
  // 260 was sent just before the drop, never confirmed played and not long enough ago to have been heard → 300.
  assert.equal(h.lastText(), LINES.lineBack(300));
  h.played(); assert.equal(h.lastText(), clockPhrase(260), 'the clock carries on from the re-anchored price');
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will', durationUntilInterruptMs: 1400 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  assert.deepEqual([h.outcomes[0].outcome, h.outcomes[0].hammerPrice], ['sold_caller', 260]);
});

test('the line drops after a price played in full: the caller is re-anchored on it, never on a lower phrase they missed', async () => {
  const h = harness();
  await h.toClock(); h.step(2); // 300, 260 played; 220 in flight
  h.timers.advance(5000); // 220's price words were long since due (send + first audio + price end), CR never confirmed
  h.s.suspend(); h.s.resume();
  assert.equal(h.lastText(), LINES.lineBack(220), 'timed as heard before the drop: the lower price stands');
  const h2 = harness();
  await h2.toClock(); h2.step(2);
  h2.s.suspend(); h2.timers.advance(5000); h2.s.resume(); // the time spent off the line does not count as hearing
  assert.equal(h2.lastText(), LINES.lineBack(260));
});

test('the line never comes back: the open round is abandoned, not sold to the room', async () => {
  const h = harness();
  await h.toClock(); h.step(4);
  h.s.suspend(); h.timers.advance(15000); h.s.dispose('socket-closed');
  assert.deepEqual(h.outcomes.map(o => o.outcome), ['abandoned']);
  assert.equal(h.ended, 'socket-closed');
});

test('the line drops during a hammer line: the sale stands and the next lot starts on reconnect', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  h.s.suspend(); h.timers.advance(3000);
  const before = h.texts().length;
  h.s.resume();
  assert.equal(h.outcomes.length, 1);
  assert.match(h.texts()[before] ?? '', /^Lot two\./);
});

test('the caller cuts "Leaving the saleroom?" short: the reply window opens at once, not after a 9 s fallback', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.llm.script['I have to go.'] = ['leave', ''];
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 });
  h.msg({ type: 'prompt', voicePrompt: 'I have to go.', last: true, turnState: 'end' });
  await flush();
  assert.equal(h.lastText(), LINES.leaveAsk);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Leaving the', durationUntilInterruptMs: 500 }); // a cough, no prompt
  h.timers.advance(TIMING.noBidMs + 1);
  assert.equal(h.lastText(), LINES.noBid(260, true), 'silence after the cut question resumes the clock within the no-bid window');
});

test('a rules question gets the fixed rules line from code, never a model paraphrase, then the frozen price', async () => {
  for (const q of ['Do I shout mine?', 'Mine? What does that mean?', 'How do I bid?']) {
    const h = harness();
    await h.toClock(); h.step(1);
    h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will', durationUntilInterruptMs: 1200 });
    h.msg({ type: 'prompt', voicePrompt: q, last: true, turnState: 'end' });
    await flush();
    assert.deepEqual(h.texts().slice(-2), [LINES.rules, LINES.still(260)], q);
    assert.equal(h.llm.calls.filter(c => c.mode === 'frozen').length, 0, `${q}: no model call`);
  }
});

test('the cap passes while the line is down: on reconnect the call is ended again, not left silent', async () => {
  const h = harness({ capMs: 30000 });
  await h.toClock(); h.step(1);
  h.s.suspend(); h.timers.advance(60000); // cap, closing line (fallback-paced) and `end` all go into the dead socket
  assert.equal(h.ended, 'time');
  const ends = h.out.filter(m => m.type === 'end').length;
  h.s.resume();
  assert.equal(h.out.filter(m => m.type === 'end').length, ends + 1);
  assert.equal(JSON.parse(String(h.out.at(-1)?.handoffData)).reason, 'time');
});

test('a late tokensPlayed cannot charge the higher price: a step phrase whose generous estimated end has passed counts', async () => {
  const h = harness();
  await h.toClock(); h.step(1); // 300 played, 260 sent
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: '', durationUntilInterruptMs: 0 }); // frozen at 300
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' });
  h.timers.advance(TIMING.frozenCeilingMs + 1); // ceiling: "No bid heard ... Now at two sixty" (uncuttable)
  h.msg({ type: 'prompt', voicePrompt: 'so anyway', last: false, turnState: 'interim' });
  h.timers.advance(6250); // past the step line's generous estimate (18 words ≈ 6.2 s), before the next ceiling; tokensPlayed is late
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  await flush();
  assert.equal(h.outcomes[0]?.hammerPrice, 260, 'the confirmation arriving after the bid must not cost the caller 40');
});

test('a phrase sent with no open socket is never counted as heard', async () => {
  const h = harness();
  await h.toClock(); h.step(1); // 300 played; 260 in flight
  h.out.length = 0;
  (h.s as unknown as { d: { out: { send: () => boolean } } }).d.out.send = () => false; // the socket is gone
  h.played(); // 260 played → 220 "sent" into nothing
  h.timers.advance(5000);
  (h.s as unknown as { d: { out: { send: (m: Record<string, unknown>) => void } } }).d.out.send = m => { h.out.push(m); };
  h.msg({ type: 'dtmf', digit: '1' }); // no interrupt follows: the no-interrupt rule prices it
  h.timers.advance(TIMING.waitInterruptMs + 10);
  assert.equal(h.outcomes[0]?.hammerPrice, 260, '220 never left the process');
});

test('a dispute cites what the CLOCK had said, never an answer line cut later', async () => {
  const h = harness();
  await h.toClock(); h.step(2);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two twenty, who will take it', durationUntilInterruptMs: 1500 });
  h.llm.script['What is it made of?'] = ['question', 'Gold, through and through.'];
  h.msg({ type: 'prompt', voicePrompt: 'What is it made of?', last: true, turnState: 'end' });
  await flush();
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Gold, through', durationUntilInterruptMs: 400 });
  h.msg({ type: 'prompt', voicePrompt: 'Mine!', last: true, turnState: 'end' });
  assert.equal(h.outcomes[0].hammerPrice, 220);
  h.played(); h.timers.advance(TIMING.gavelMs + 10); await flush(); h.timers.advance(TIMING.introColourMs); h.played(); // lot 2 clock
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at three', durationUntilInterruptMs: 500 });
  h.llm.script['I said two sixty!'] = ['dispute', 'The log is the log.'];
  h.msg({ type: 'prompt', voicePrompt: 'I said two sixty!', last: true, turnState: 'end' });
  await flush();
  assert.ok(h.texts().includes('The house log shows the clock had said: Now at two twenty, who will take it. '), h.texts().slice(-3).join(' | '));
});

test('a "mine" still in its confirmation window is never cut off by the ceiling, even at the floor', async () => {
  const h = harness({ rooms: [300] }); // the room's reserve is the opening price: the ceiling at 300 would sell to the room
  await h.toClock(); // 300 sent
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at three hundred, who will', durationUntilInterruptMs: 1300 }); // frozen at 300
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' });
  h.timers.advance(TIMING.frozenCeilingMs - 300);
  h.msg({ type: 'prompt', voicePrompt: 'Mine', last: false, turnState: 'start' }); // a candidate, 300 ms before the ceiling
  h.timers.advance(400); // the ceiling is due now
  assert.equal(h.outcomes.length, 0, 'the room did not take it while the bid was being confirmed');
  h.timers.advance(CONFIRM_MS);
  assert.deepEqual([h.outcomes[0]?.outcome, h.outcomes[0]?.hammerPrice], ['sold_caller', 300]);
});

test('a "mine" partial is not cut by the no-bid timer while it is being confirmed', async () => {
  const h = harness();
  await h.toClock(); h.step(1);
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty, who will take it', durationUntilInterruptMs: 1500 }); // quiet timer armed
  h.timers.advance(TIMING.noBidMs - 200);
  h.msg({ type: 'prompt', voicePrompt: 'Mine', last: false, turnState: 'start' });
  h.timers.advance(CONFIRM_MS + 10);
  assert.ok(!h.texts().some(x => x.startsWith('No bid heard')));
  assert.deepEqual([h.outcomes[0]?.outcome, h.outcomes[0]?.hammerPrice], ['sold_caller', 260]);
});

test('after a no-interrupt freeze the clock never goes back up to a price above one the caller has since heard', async () => {
  const h = harness();
  await h.toClock(); h.step(1); // 300 played, 260 sent
  h.msg({ type: 'interrupt', utteranceUntilInterrupt: '', durationUntilInterruptMs: 0 }); // frozen at 300
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'on' });
  h.timers.advance(TIMING.frozenCeilingMs + 1); // "No bid heard ... Now at two sixty" (uncuttable)
  h.msg({ type: 'prompt', voicePrompt: 'Uh', last: false, turnState: 'start' }); // no interrupt: frozen at 300 by the rule
  h.timers.advance(TIMING.waitInterruptMs + 10);
  h.played(); // the step phrase finishes: the caller heard 260
  h.msg({ type: 'info', name: 'clientSpeaking', value: 'off' });
  h.msg({ type: 'prompt', voicePrompt: 'Uh.', last: true, turnState: 'end' });
  await flush();
  assert.match(h.lastText(), /Still at two sixty, who will take it\? $/);
});

test('"Various materials" is no fact: the medium slot stays empty, so neither model nor template can cite it (G03-r03)', async () => {
  const h = harness({ medium: 'Various materials' });
  await h.toClock();
  assert.equal(h.llm.calls[0].mode, 'intro');
  assert.equal(h.llm.calls[0].slots.medium, '');
  const g = harness();
  await g.toClock();
  assert.equal(g.llm.calls[0].slots.medium, 'gold');
});
