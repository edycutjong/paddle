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
    const llm = new LlmAuctioneer([{ name: 'p', url: 'http://x', key: 'k', body: {}, ttftMs: 100 }], 1000, 2);
    const input = { mode: 'frozen' as const, title: 'Pocket watch', category: 'watch', slots: { date: '1820 to 21' }, callerText: 'Let me have it for fifty.' };
    for (let i = 0; i < 3; i++) await llm.ask(input, () => true, () => {});
    assert.equal(fetches, 2, 'the third ask never reaches a provider');
    const r = await llm.ask(input, () => true, () => {});
    assert.ok(r.events.some(e => e.kind === 'llm-budget'));
    assert.equal(r.intent, 'haggle'); assert.equal(r.sentences.length, 1, 'the haggle template still answers');
  } finally { globalThis.fetch = realFetch; }
});

test('a superseded ask aborts its network stream and speaks no template', async () => {
  const { LlmAuctioneer } = await import('../src/llm.ts');
  const realFetch = globalThis.fetch;
  let aborted = false;
  globalThis.fetch = ((_u: unknown, init: RequestInit) => new Promise((_res, rej) => {
    init.signal!.addEventListener('abort', () => { aborted = true; rej(init.signal!.reason); });
  })) as typeof fetch;
  try {
    const llm = new LlmAuctioneer([{ name: 'p', url: 'http://x', key: 'k', body: {}, ttftMs: 5000 }], 4000);
    const ac = new AbortController();
    const said: string[] = [];
    const p = llm.ask({ mode: 'frozen', title: 'Pocket watch', category: 'watch', slots: {}, callerText: 'Lovely weather' }, () => true, s => said.push(s), ac.signal);
    setTimeout(() => ac.abort(), 20);
    const r = await p;
    assert.equal(aborted, true, 'the provider request was cancelled');
    assert.deepEqual(said, [], 'nobody is waiting: no template either');
    assert.equal(r.sentences.length, 0);
  } finally { globalThis.fetch = realFetch; }
});

test('one deadline for the whole ask: a slow first provider leaves the failover only what remains', async () => {
  const { LlmAuctioneer } = await import('../src/llm.ts');
  const realFetch = globalThis.fetch;
  const started: number[] = [];
  const t0 = performance.now();
  globalThis.fetch = ((_u: unknown, init: RequestInit) => { started.push(performance.now() - t0); return new Promise((_res, rej) => {
    init.signal!.addEventListener('abort', () => rej(init.signal!.reason)); }); }) as typeof fetch;
  try {
    const llm = new LlmAuctioneer([{ name: 'a', url: 'http://a', key: 'k', body: {}, ttftMs: 5000 }, { name: 'b', url: 'http://b', key: 'k', body: {}, ttftMs: 5000 }], 600);
    const t = performance.now();
    const r = await llm.ask({ mode: 'frozen', title: 'Pocket watch', category: 'watch', slots: {}, callerText: 'Lovely weather' }, () => true, () => {});
    assert.ok(performance.now() - t < 1100, `took ${Math.round(performance.now() - t)} ms; per-provider budgets would take 1200`);
    assert.equal(started.length, 1, 'no time left for the second provider');
    assert.ok(r.events.some(e => e.kind === 'llm-error' && e.detail.error === 'deadline'));
    assert.equal(r.sentences.length, 1, 'the template still answers');
  } finally { globalThis.fetch = realFetch; }
});

/** A provider that streams one fixed reply (OpenAI-compatible SSE). */
function sse(reply: string): typeof fetch {
  return (async () => new Response(new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`)); c.close();
  } }), { status: 200 })) as typeof fetch;
}

test('a factual answer must come from the card: no slot → the template answers from the card; rules → the code line', async () => {
  const { LlmAuctioneer } = await import('../src/llm.ts');
  const { RULES_LINE } = await import('../src/bid.ts');
  const realFetch = globalThis.fetch;
  const ask = async (reply: string, callerText: string) => {
    globalThis.fetch = sse(reply);
    const said: string[] = [];
    const r = await new LlmAuctioneer([{ name: 'p', url: 'http://x', key: 'k', body: {}, ttftMs: 2000 }], 3000)
      .ask({ mode: 'frozen', title: 'Pocket watch', category: 'watch', slots: { medium: 'gold', date: '1820 to 21' }, callerText }, () => true, s => said.push(s));
    return { said, r };
  };
  try {
    let x = await ask('question\nIt is made of solid silver.', "What's it made of?"); // an invented fact, no slot
    assert.deepEqual(x.said, ['The card says gold.']);
    assert.ok(x.r.events.some(e => e.kind === 'grounding-guard'));
    x = await ask('question\nIt is made of {medium}.', "What's it made of?");
    assert.deepEqual(x.said, ['It is made of gold.']);
    x = await ask('question\nThe card does not record who owned it.', 'Did a queen own it?');
    assert.deepEqual(x.said, ['The card does not record who owned it.']);
    x = await ask('question\nIt was owned by a queen.', 'Did a queen own it?');
    assert.notDeepEqual(x.said, ['It was owned by a queen.'], 'an invented fact never reaches the caller');
    x = await ask('question\nPress the button to confirm the last bid you heard.', 'Same eye?'); // real call
    assert.deepEqual(x.said, [RULES_LINE]);
    x = await ask('chatter\nA fine day for a sale of a different kind.', 'Lovely weather');
    assert.equal(x.said.length, 1, 'chatter keeps its voice');
  } finally { globalThis.fetch = realFetch; }
});

test('template: an empty medium slot is said to be unrecorded, never filled in (G03-r03)', async () => {
  const { templateLine } = await import('../src/llm.ts');
  const base = { mode: 'frozen' as const, title: 'Music box', category: 'music box', callerText: "What's it made of?" };
  assert.equal(templateLine('question', { ...base, slots: { medium: '' } }), 'The catalogue does not record what it is made of.');
  assert.equal(templateLine('question', { ...base, slots: { medium: 'gold' } }), 'The card says gold.');
});
