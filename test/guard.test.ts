import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkNumerals } from '../src/guard/numerals.ts';
import { badSlots, fillSlots, takeSentences } from '../src/guard/schema.ts';

test('numeral guard rejects digits and number words, allows the pronoun "one" and slots', () => {
  for (const s of ['Let it go for 50.', 'Fifty and it is yours.', 'A hundred, no less.', 'Twenty bucks?', 'One dollar is too little.',
    'It costs one hundred.', 'Give me a grand.', '$5 is fine.']) assert.equal(checkNumerals(s).ok, false, s);
  for (const s of ['This one is a beauty.', 'It dates from {date}.', 'The clock sets the prices, not me.', 'No one bids like you.'])
    assert.equal(checkNumerals(s).ok, true, s);
});

test('slots: unknown or empty slot names are rejected; known ones are filled by code', () => {
  assert.deepEqual(badSlots('By {maker} in {place}.', { maker: 'Roskell', place: '' }), ['place']);
  assert.deepEqual(badSlots('Price {price}.', {}), ['price']);
  assert.equal(fillSlots('It dates from {date}.', { date: '1820 to 21' }), 'It dates from 1820 to 21.');
});

test('sentence splitter streams complete sentences and keeps the remainder', () => {
  assert.deepEqual(takeSentences('It is gold. And it ticks'), [['It is gold.'], 'And it ticks']);
  assert.deepEqual(takeSentences('It is gold. And it ticks', true), [['It is gold.', 'And it ticks'], '']);
  assert.deepEqual(takeSentences('Really?! Yes. '), [['Really?!', 'Yes.'], '']);
});

test('when every model fails, code still guesses the intent from the words', async () => {
  const { codeIntent } = await import('../src/llm.ts');
  assert.equal(codeIntent('Who made it and when?'), 'question');
  assert.equal(codeIntent('Let me have it for fifty.'), 'haggle');
  assert.equal(codeIntent('I said one-sixty!'), 'dispute');
  assert.equal(codeIntent('I have to go.'), 'leave');
  assert.equal(codeIntent('Lovely weather'), 'chatter');
});

test('ordinals are numbers: the model cannot date an object the catalogue did not', () => {
  for (const s of ['It was carved in the eighteenth century.', 'A nineteenth-century beauty.', 'Made for the twentieth anniversary.',
    'Older than the first millennium.', 'A second century relic.'])
    assert.equal(checkNumerals(s).ok, false, s);
  for (const s of ['The first lot of the day.', 'Give it a second look.', 'It dates from {date}.', 'A gem of a forgotten era.'])
    assert.equal(checkNumerals(s).ok, true, s);
});

test('sale guard: a model line may explain how to buy, never announce or confirm a sale', async () => {
  const { checkSaleWords } = await import('../src/guard/sale.ts');
  for (const s of ['Sold to you, then.', "It's yours, my friend.", 'Congratulations on a fine choice.', "You've won it.", "It's a deal."])
    assert.equal(checkSaleWords(s).ok, false, s);
  for (const s of ['Shout “mine” or press any key to buy at the last price you heard.', 'The clock sets the prices in this room.',
    'Yours to imagine on a winter mantel.', 'Picture it on a gentleman’s waistcoat.'])
    assert.equal(checkSaleWords(s).ok, true, s);
});

test('model budget: past the per-call cap the templates answer and no provider is called', async () => {
  const { LlmAuctioneer } = await import('../src/llm.ts');
  let fetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => { fetches++; throw new Error('offline'); }) as typeof fetch;
  try {
    const llm = new LlmAuctioneer([{ name: 'p', url: 'http://x', key: 'k', body: {}, ttftMs: 100 }], 200, 2);
    const input = { mode: 'frozen' as const, title: 'Pocket watch', category: 'watch', slots: { date: '1820 to 21' }, callerText: 'Let me have it for fifty.' };
    for (let i = 0; i < 3; i++) await llm.ask(input, () => true, () => {});
    assert.equal(fetches, 2, 'the third ask never reaches a provider');
    const r = await llm.ask(input, () => true, () => {});
    assert.ok(r.events.some(e => e.kind === 'llm-budget'));
    assert.equal(r.intent, 'haggle'); assert.equal(r.sentences.length, 1, 'the haggle template still answers');
  } finally { globalThis.fetch = realFetch; }
});
