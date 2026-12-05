// Dev tool: screenshots + console/CSP check of the board pages. usage: node scripts/ui/shots.mjs <base> <outdir> [waitMs]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const [base = 'http://127.0.0.1:8099', out = '/tmp/shots', wait = '9000'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--no-sandbox'] });
const problems = [];
for (const [name, path, w, h] of [['board-1440', '/', 1440, 1000], ['board-375', '/', 375, 900], ['judge-1280', '/judge', 1280, 900], ['judge-375', '/judge', 375, 800], ['evidence-1280', '/evidence', 1280, 900], ['relay-1280', '/relay-log', 1280, 700]]) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(`${name}: ${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', e => problems.push(`${name}: pageerror: ${String(e).slice(0, 200)}`));
  page.on('requestfailed', r => problems.push(`${name}: requestfailed ${r.url()}`));
  page.on('response', r => { if (r.status() >= 400) problems.push(`${name}: HTTP ${r.status()} ${r.url()}`); });
  await page.goto(base + path, { waitUntil: 'networkidle2' }).catch(() => {});
  await new Promise(r => setTimeout(r, Number(wait)));
  const sw = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  if (sw[0] > sw[1]) problems.push(`${name}: horizontal overflow ${sw[0]} > ${sw[1]}`);
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  await page.close();
}
await browser.close();
console.log(problems.length ? problems.join('\n') : 'no console problems');
