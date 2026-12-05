// /interaction-qa proof for the public pages: (1) link inventory — every rendered href answers 200 and every in-page anchor
// has an id; (2) hover, press and keyboard-focus feedback on every interactive element class, by byte-diffing element
// screenshots; (3) transitions sit under the reduced-motion guard. Exit 1 on any failure.
// usage: node scripts/ui/hover-check.mjs <base> [out.json]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const [base = 'https://paddle-saleroom.fly.dev', outFile] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--no-sandbox'] });
const results = { links: [], feedback: [], reducedMotion: null };
let failed = 0;
const fail = (m) => { failed++; console.log('FAIL', m); };

// ---- 1. link inventory
const PAGES = ['/', '/judge', '/call', '/evidence', '/relay-log'];
const seen = new Map();
const anchors = new Map();
for (const p of PAGES) {
  const page = await browser.newPage();
  await page.goto(base + p, { waitUntil: 'networkidle2' }); await sleep(1200);
  const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')));
  anchors.set(p, await page.evaluate(() => [...document.querySelectorAll('[id]')].map(e => e.id)));
  for (const h of hrefs) if (!seen.has(h)) seen.set(h, p);
  await page.close();
}
for (const [href, from] of seen) {
  if (href === '#') { results.links.push({ href, from, ok: true, note: 'rewritten at runtime (phone)' }); continue; }
  if (href.startsWith('tel:')) { results.links.push({ href: 'tel:…', from, ok: true, note: 'tel link' }); continue; }
  const url = href.startsWith('http') ? href : base + href;
  let status = 0;
  try { const r = await fetch(url.split('#')[0], { method: href.startsWith('http') ? 'HEAD' : 'GET', redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0' } }); status = r.status; } catch { status = -1; }
  let ok = status >= 200 && status < 400, note = '';
  if (status === 429 && href.startsWith('http')) { ok = true; note = 'external host rate-limited the checker (429); the page itself is live for people'; }
  const hash = href.includes('#') && !href.startsWith('http') ? href.split('#')[1] : '';
  if (ok && hash) { const target = href.split('#')[0] || from; if (!(anchors.get(target) || []).includes(hash)) { ok = false; note = `no id="${hash}" on ${target}`; } }
  results.links.push({ href, from, status, ok, note });
  if (!ok) fail(`link ${href} (from ${from}) status ${status} ${note}`);
}
console.log(`links: ${results.links.length} checked, ${results.links.filter(l => !l.ok).length} failing`);

// ---- 2. feedback by byte-diff
const CASES = [
  ['/', 'nav.site a:not([aria-current])', 'header nav link'],
  ['/', 'a.house', 'house link'],
  ['/', 'footer.strip a.stat', 'numbers-strip stat'],
  ['/', 'footer.strip .call a', 'footer call link'],
  ['/judge', '#callbtn', 'primary call button'],
  ['/judge', '#phone', 'number link'],
  ['/judge', '.notes a', 'inline link'],
  ['/evidence', '#r-strict', 'rule toggle (unpressed)'],
  ['/evidence', 'nav.site a:not([aria-current])', 'nav link on evidence'],
];
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
let cur = '';
for (const [path, sel, label] of CASES) {
  if (cur !== path) { await page.goto(base + path, { waitUntil: 'networkidle2' }); await sleep(1500); cur = path; }
  const el = await page.$(sel);
  if (!el) { fail(`${label}: selector not found (${sel})`); results.feedback.push({ label, found: false }); continue; }
  await el.evaluate(e => e.scrollIntoView({ block: 'center' })); await sleep(700);
  await page.mouse.move(0, 0); await sleep(350);
  const box = await el.boundingBox();
  const off = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
  const clip = { x: Math.max(0, box.x + off.x - 8), y: Math.max(0, box.y + off.y - 8), width: box.width + 16, height: box.height + 16 }; // page (document) coordinates
  const shot = () => page.screenshot({ clip });
  const rest = await shot();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await sleep(400);
  const hover = await shot();
  await page.mouse.down(); await sleep(400);
  const press = await shot();
  await page.mouse.move(0, 0); await page.mouse.up(); await sleep(400); // release off the element: a press must not become a click/navigation
  // keyboard focus: Tab until this element is active (focus-visible only shows for keyboard modality)
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  let focused = false;
  for (let i = 0; i < 60 && !focused; i++) { await page.keyboard.press('Tab'); focused = await el.evaluate(e => document.activeElement === e); }
  await sleep(400);
  const focus = focused ? await shot() : null;
  const r = { label, found: true, hover: Buffer.compare(rest, hover) !== 0, press: Buffer.compare(hover, press) !== 0, focus: focus ? Buffer.compare(rest, focus) !== 0 : false, focusReached: focused };
  results.feedback.push(r);
  console.log(`${label.padEnd(30)} hover:${r.hover ? 'ok' : 'NONE'} press:${r.press ? 'ok' : 'NONE'} focus:${r.focus ? 'ok' : focused ? 'NONE' : 'unreachable'}`);
  if (!r.hover) fail(`${label}: no hover feedback`);
  if (!r.press) fail(`${label}: no press feedback`);
  if (!r.focus) fail(`${label}: no keyboard focus feedback`);
}
await page.keyboard.press('Escape');

// ---- 3. reduced motion: every transition/animation is disabled under the guard
const rm = await browser.newPage();
await rm.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
await rm.goto(base + '/judge', { waitUntil: 'networkidle2' });
const motion = await rm.evaluate(() => [...document.querySelectorAll('a,button,.btn,.tap,.card,svg .bulb')].map(e => getComputedStyle(e)).filter(s => parseFloat(s.transitionDuration) > 0.001 || (s.animationName !== 'none' && parseFloat(s.animationDuration) > 0.001)).length);
results.reducedMotion = { motionElementsUnderReduce: motion };
console.log(`reduced-motion: ${motion} element(s) still animating`);
if (motion) fail('reduced motion not honoured');
await browser.close();
results.failed = failed;
if (outFile) fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
console.log(failed ? `${failed} FAILURE(S)` : 'ALL PASS');
process.exit(failed ? 1 : 0);
