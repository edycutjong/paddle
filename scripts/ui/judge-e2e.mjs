// Live acceptance for the browser call button (build-plan items 14 and 15) against a deployed URL, in real headless
// Chrome with a fake microphone: two browsers call at once from /judge, each must see ITS OWN dial (item 15); one of them
// calls again from the same browser profile and must keep its paddle (item 14). Writes evidence/p1d/judge-e2e.json + PNGs.
// usage: node scripts/ui/judge-e2e.mjs <base> <outdir>
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const [base = 'https://paddle-saleroom.fly.dev', out = 'evidence/p1d'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new',
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const log = [];
const note = (who, what, extra = {}) => { const row = { t: new Date().toISOString(), who, what, ...extra }; log.push(row); console.log(JSON.stringify(row)); };

async function open(name) {
  const ctx = await browser.createBrowserContext();
  await ctx.overridePermissions(base, ['microphone']);
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 1000 });
  const problems = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text().slice(0, 160)); });
  page.on('pageerror', e => problems.push('pageerror ' + String(e).slice(0, 160)));
  await page.goto(base + '/judge', { waitUntil: 'networkidle2' });
  return { name, ctx, page, problems };
}
const read = p => p.evaluate(() => ({
  call: document.getElementById('callstate')?.textContent, callS: document.getElementById('callstate')?.dataset.s,
  lot: document.querySelector('.dial .lotno')?.textContent, price: document.querySelector('.dial .price')?.textContent,
  state: document.querySelector('.dial .state')?.textContent, title: document.querySelector('#card h2')?.textContent,
  tape: [...document.querySelectorAll('.tape .row')].map(r => r.textContent), err: document.getElementById('callerr')?.hidden ? '' : document.getElementById('callerr')?.textContent,
}));
async function until(page, pred, ms, label) {
  const t0 = Date.now();
  for (;;) { const s = await read(page); if (pred(s)) return s; if (Date.now() - t0 > ms) throw new Error('timeout: ' + label + ' ' + JSON.stringify(s)); await sleep(500); }
}
const paddleOf = s => Number(/PADDLE (\d+)/.exec(s.lot || '')?.[1]);

const A = await open('A'), B = await open('B');
await Promise.all([A.page.click('#callbtn'), B.page.click('#callbtn')]);
const [a1, b1] = await Promise.all([until(A.page, s => s.callS === 'live' && /PADDLE \d+/.test(s.lot || ''), 60000, 'A live'), until(B.page, s => s.callS === 'live' && /PADDLE \d+/.test(s.lot || ''), 60000, 'B live')]);
note('A', 'live', { lot: a1.lot }); note('B', 'live', { lot: b1.lot });
const pA = paddleOf(a1), pB = paddleOf(b1);
note('both', 'distinct own lines (item 15)', { paddleA: pA, paddleB: pB, distinct: pA !== pB });

// wait for both clocks, then bid on A with the keypad, leave B running while a third page loads the public board
await Promise.all([until(A.page, s => s.state === 'CLOCK RUNNING', 90000, 'A clock'), until(B.page, s => s.state === 'CLOCK RUNNING', 90000, 'B clock')]);
const board = await (await browser.createBrowserContext()).newPage();
await board.setViewport({ width: 1440, height: 1000 });
await board.goto(base + '/', { waitUntil: 'networkidle2' });
await sleep(1500);
const bs = await board.evaluate(() => ({ count: document.querySelector('.linecount')?.textContent || '', lot: document.querySelector('.dial .lotno')?.textContent, state: document.querySelector('.dial .state')?.textContent }));
note('board', 'public board with two live lines', bs);
await board.screenshot({ path: `${out}/live-board-two-lines.png` });
await A.page.screenshot({ path: `${out}/judge-A-clock.png` });
await B.page.screenshot({ path: `${out}/judge-B-clock.png` });
await sleep(3000);
await A.page.click('#keypad button:nth-child(5)'); // key "5": any key is a bid
note('A', 'pressed key 5');
const aSold = await until(A.page, s => s.state === 'Sold', 40000, 'A sold');
note('A', 'sold', { price: aSold.price, tape: aSold.tape, title: aSold.title });
await A.page.screenshot({ path: `${out}/judge-A-sold.png` });
const bNow = await read(B.page);
note('B', 'still its own line while A sold', { lot: bNow.lot, state: bNow.state, price: bNow.price });
await board.screenshot({ path: `${out}/live-board-after-A-sold.png` }).catch(() => {});
await B.page.click('#hangup'); await until(B.page, s => s.callS === 'ended', 20000, 'B ended');
await A.page.click('#hangup').catch(() => {}); await sleep(1500);
note('A', 'first call over', await read(A.page).then(s => ({ call: s.call })));

// item 14: A calls again from the same browser profile and keeps its paddle
await A.page.reload({ waitUntil: 'networkidle2' });
await A.page.click('#callbtn');
const a2 = await until(A.page, s => s.callS === 'live' && /PADDLE \d+/.test(s.lot || ''), 60000, 'A2 live');
note('A', 'second call', { lot: a2.lot, samePaddle: paddleOf(a2) === pA });
await sleep(8000);
await A.page.screenshot({ path: `${out}/judge-A-second-call.png` });
// hover / press feedback on the in-call controls (the interaction-qa byte-diff, for elements that only exist during a call)
const fb = {};
for (const [label, sel] of [['keypad key', '#keypad button:nth-child(3)'], ['hang up', '#hangup']]) {
  const el = await A.page.$(sel); await el.evaluate(e => e.scrollIntoView({ block: 'center' })); await sleep(500);
  await A.page.mouse.move(0, 0); await sleep(300);
  const box = await el.boundingBox(), off = await A.page.evaluate(() => ({ x: scrollX, y: scrollY }));
  const clip = { x: box.x + off.x - 8, y: box.y + off.y - 8, width: box.width + 16, height: box.height + 16 };
  const rest = await A.page.screenshot({ clip });
  await A.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await sleep(400);
  const hover = await A.page.screenshot({ clip });
  fb[label] = { hover: Buffer.compare(rest, hover) !== 0 };
  await A.page.mouse.move(0, 0); await sleep(300);
}
note('A', 'in-call hover feedback', fb);
await A.page.click('#hangup'); await sleep(1500);
const result = { base, inCallHover: fb, paddleA: pA, paddleB: pB, item15_distinct_own_lines: pA !== pB, item14_same_paddle_second_call: paddleOf(a2) === pA, aSold: { price: aSold.price, tape: aSold.tape },
  console: { A: A.problems, B: B.problems }, log };
fs.writeFileSync(`${out}/judge-e2e.json`, JSON.stringify(result, null, 1));
await browser.close();
console.log(JSON.stringify({ item15: result.item15_distinct_own_lines, item14: result.item14_same_paddle_second_call, consoleA: A.problems.length, consoleB: B.problems.length }));
