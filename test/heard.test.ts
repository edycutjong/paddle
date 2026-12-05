// The heard-price resolver: replay fixtures, including the tie fixture and the P1a current-phrase shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, noInterruptPrice, normUtterance, type SentPhrase } from '../src/heard.ts';
import { clockPhrase } from '../src/words.ts';

let seq = 0;
const clock = (p: number): SentPhrase => ({ seq: seq++, price: p, text: clockPhrase(p) });
const line = (t: string): SentPhrase => ({ seq: seq++, price: null, text: t });
const intro = [line('Lot one. Pocket watch, by Robert Roskell, 1820 to 21. '), line('Game value, three hundred to five hundred. ')];

test('fixture (tie): "Now at one-eigh" → {180, A2+tie, ambiguous}; a clean A2 sale here would fail item 4', () => {
  const sent = [...intro, clock(300), clock(260), clock(220), clock(180)];
  const h = resolve(sent, 'Now at one-eigh');
  assert.equal(h.price, 180); assert.equal(h.rule, 'A2+tie'); assert.equal(h.ambiguous, true); assert.equal(h.partialLast, true);
});

test('"Now at on" → the next price as a tie; "Now at" → the previous price, clean A2', () => {
  const sent = [...intro, clock(300), clock(260), clock(220), clock(180)];
  assert.deepEqual([resolve(sent, 'Now at on').price, resolve(sent, 'Now at on').rule], [180, 'A2+tie']);
  assert.deepEqual([resolve(sent, 'Now at').price, resolve(sent, 'Now at').rule, resolve(sent, 'Now at').ambiguous], [220, 'A2', false]);
});

test('P1a shape: the utterance holds the CURRENT phrase only; a full phrase is a clean sale at its price', () => {
  const sent = [...intro, clock(500), clock(460), clock(420), clock(380), clock(340), clock(320)];
  const h = resolve(sent, 'Now at three twenty, who will take it');
  assert.equal(h.price, 320); assert.equal(h.rule, 'A2'); assert.equal(h.ambiguous, false);
});

test('price heard, filler cut: "Now at two twenty, who" → 220 A2', () => {
  const sent = [...intro, clock(300), clock(260), clock(220)];
  assert.equal(resolve(sent, 'Now at two twenty, who').price, 220);
  assert.equal(resolve(sent, 'Now at two twenty, who').rule, 'A2');
});

test('two-word price half spoken ("Now at one" of one eighty) is a tie at one eighty', () => {
  const sent = [...intro, clock(300), clock(260), clock(220), clock(180)];
  const h = resolve(sent, 'Now at one');
  assert.equal(h.price, 180); assert.equal(h.rule, 'A2+tie');
});

test('P0c shape: backlogged phrases reported together still align', () => {
  const sent = [...intro, clock(300), clock(260), clock(220), clock(180)];
  const h = resolve(sent, 'Now at two sixty, who will take it? Now at two twenty, who will take it? Now at one-eigh');
  assert.equal(h.price, 180); assert.equal(h.rule, 'A2+tie');
  assert.equal(resolve(sent, 'Now at two sixty, who will take it? Now at two twenty').price, 220);
});

test('empty utterance (interrupt in the gap before the next phrase sounds) → the last phrase fully played', () => {
  const sent = [...intro, clock(300), clock(260)];
  const h = resolve(sent, '');
  assert.equal(h.price, 300); assert.equal(h.rule, 'A2');
});

test('no price sent yet in the round (intro) → null, no sale possible', () => {
  assert.equal(resolve(intro, 'Lot one. Pocket').price, null);
  assert.equal(resolve([line('Lot five. ')], 'Lot five').price, null);
});

test('digit and punctuation forms normalise to the spoken words', () => {
  assert.deepEqual(normUtterance('Now at $180, who?'), ['now', 'at', 'one', 'eighty', 'who']);
  assert.deepEqual(normUtterance('$480,000.'), 'four eight zero zero zero zero'.split(' '));
  const sent = [...intro, clock(300), clock(260), clock(220), clock(180)];
  assert.equal(resolve(sent, 'Now at 180, who will take it?').price, 180);
});

test('an interrupt during an answer aligns to the answer text and keeps the last clock price', () => {
  const sent = [...intro, clock(300), clock(260), line('It dates from 1820 to 21. ')];
  const h = resolve(sent, 'It dates from');
  assert.equal(h.price, 260); assert.equal(h.rule, 'A2');
});

test('"No bid heard. Still at X" is a clock phrase: a cut inside it before X completes keeps the previous price', () => {
  const sent = [...intro, clock(300), clock(260), { seq: seq++, price: 260, text: 'No bid heard. Still at two sixty, who will take it? ' }, clock(220)];
  assert.equal(resolve(sent, 'No bid heard. Still at two sixty').price, 260);
  assert.equal(resolve(sent, 'Now at two tw').price, 220);
  assert.equal(resolve(sent, 'Now at two tw').rule, 'A2+tie');
});

test('text that aligns nowhere is flagged unaligned, priced at the last price before the latest phrase', () => {
  const sent = [...intro, clock(300), clock(260), clock(220)];
  const h = resolve(sent, 'completely different words');
  assert.equal(h.rule, 'unaligned'); assert.equal(h.ambiguous, true); assert.equal(h.price, 260);
});

test('no-interrupt rule: never the in-flight phrase unless its price words are confirmed or estimated played', () => {
  const sent = [{ seq: 1, price: 300, text: clockPhrase(300), t: 0, played: true }, { seq: 2, price: 260, text: clockPhrase(260), t: 2000 }];
  assert.equal(noInterruptPrice(sent, 2500).price, 300);           // 500 ms after send: price words not yet out
  assert.equal(noInterruptPrice(sent, 2500).by, 'tokensPlayed');
  assert.equal(noInterruptPrice(sent, 3100).price, 260);           // send + 216 + 800 ≤ onset
  assert.equal(noInterruptPrice(sent, 3100).by, 'timing');
  assert.equal(noInterruptPrice([], 1000).price, null);
});

test('real call A (P1b): "Still at two " after two forty was heard is a clean A2 at 240, not a tie', () => {
  const sent = [...intro, clock(300), clock(280), clock(260), clock(240), line('It dates from 19th century. '),
    { seq: seq++, price: 240, text: 'Still at two forty, who will take it? ' }];
  const h = resolve(sent, 'Still at two ');
  assert.deepEqual([h.price, h.rule, h.ambiguous], [240, 'A2', false]);
});

test('no-interrupt timing is caller-favourable: a price counts as heard from send + 196 + 600 ms, not the medians', async () => {
  const { noInterruptPrice } = await import('../src/heard.ts');
  const sent = [{ seq: 0, price: 300, text: 'Now at three hundred, who will take it? ', t: 0, played: true },
    { seq: 1, price: 260, text: 'Now at two sixty, who will take it? ', t: 2000 }];
  assert.equal(noInterruptPrice(sent, 2000 + 800).price, 260, 'a fast price had ended: the old medians (1016 ms) billed 300');
  assert.equal(noInterruptPrice(sent, 2000 + 700).price, 300, 'before any measured price could have ended');
});
