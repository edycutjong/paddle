// A reactive bench caller for the full public flow. Places ONE real call (Voice JS SDK in headless Chrome → TwiML App
// → /voice → ConversationRelay), watches the server's own session log through the admin API, and fires synthetic
// clips or keypad digits at chosen moments ("700 ms after the clock SENT one-eighty"). Every outcome is then checked
// against the dual-channel recording by scripts/measure/p1b_report.py, not against this script's intentions.
// Usage: node scripts/bench/scenario.ts <scenario.json> --out <dir>
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import twilio from 'twilio';
import puppeteer from 'puppeteer-core';

interface Step {
  lot: number;
  on: 'clock' | 'still' | 'kind' | 'interrupt' | 'round';
  price?: number;
  /** on:'clock': the nth 'Now at' phrase of the round (1-based), whatever its price. */
  nth?: number;
  kind?: string;
  after: number;
  do: string;          // clip name | 'dtmf:<d>' | 'none'
  note?: string;
}
interface Scenario { name: string; params: Record<string, string>; steps: Step[]; maxMs?: number }

const { values: a, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: 'string' }, base: { type: 'string', default: 'https://paddle-saleroom.fly.dev' } } });
const sc = JSON.parse(fs.readFileSync(positionals[0], 'utf8')) as Scenario;
if (!a.out) throw new Error('--out required');
fs.mkdirSync(a.out, { recursive: true });

const readEnv = (f: string) => Object.fromEntries(fs.readFileSync(f, 'utf8').split('\n').filter(l => l.includes('=') && !l.startsWith('#'))
  .map(l => [l.slice(0, l.indexOf('=')).replace(/^export /, ''), l.slice(l.indexOf('=') + 1).trim()]));
const env = readEnv(process.env.TWILIO_ENV_FILE || os.homedir() + '/.config/twilio/twilio.env');
const app = readEnv(os.homedir() + '/.config/paddle/app.env').TWIML_APP_SID;
const admin = fs.readFileSync(os.homedir() + '/.config/paddle/admin.token', 'utf8').trim();
const identity = process.env.BENCH_IDENTITY || 'paddle-bench';

const { AccessToken } = twilio.jwt; const { VoiceGrant } = AccessToken;
const tok = new AccessToken(env.TWILIO_ACCOUNT_SID, env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET, { identity, ttl: 900 });
tok.addGrant(new VoiceGrant({ outgoingApplicationSid: app }));

const here = path.dirname(new URL(import.meta.url).pathname);
const sdk = path.join(here, '../../node_modules/@twilio/voice-sdk/dist/twilio.min.js');
const srv = http.createServer((q, r) => {
  const u = (q.url || '/').split('?')[0];
  if (u === '/') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(fs.readFileSync(path.join(here, 'client.html'))); }
  if (u === '/twilio.min.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(fs.readFileSync(sdk)); }
  const m = u.match(/^\/clips\/([a-z0-9-]+)\.wav$/);
  if (m) { r.writeHead(200, { 'content-type': 'audio/wav' }); return r.end(fs.readFileSync(path.join(here, 'clips', m[1] + '.wav'))); }
  r.writeHead(404); r.end();
}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const port = (srv.address() as { port: number }).port;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'] });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${port}/`);
const clipNames = [...new Set(sc.steps.map(s => s.do).filter(d => d !== 'none' && !d.startsWith('dtmf:')))];
await page.evaluate((t, p) => (window as any).init(t, '', p), tok.toJwt(), sc.params);
await page.evaluate(n => (window as any).loadClips(n), clipNames);
for (let i = 0; i < 100 && !(await page.evaluate(() => (window as any).accepted)); i++) await sleep(200);
const sid: string = await page.evaluate(() => (window as any).callSid);
console.log('callSid', sid, sc.name);

type Row = { t: number; wall: number; k: string; [x: string]: any };
const fired: { step: number; note?: string; do: string; triggerWall: number; targetWall: number; firedWall: number; lateMs: number }[] = [];
async function rows(): Promise<Row[]> {
  const r = await fetch(`${a.base}/admin/session?callSid=${sid}`, { headers: { authorization: `Bearer ${admin}` } });
  return r.ok ? ((await r.json()) as { rows: Row[] }).rows : [];
}
function matches(s: Step, r: Row): boolean {
  const k = s.lot - 1;
  if (s.on === 'round') return r.k === 'round-start' && r.round === k;
  if (r.k === 'ev-interrupt') return s.on === 'interrupt' && r.round === k;
  if (r.k !== 'out-text' || r.round !== k) return false;
  if (s.on === 'clock') return r.kind === 'clock' && r.price === s.price && String(r.text).startsWith('Now at');
  if (s.on === 'still') return r.kind === 'clock' && (s.price === undefined || r.price === s.price) && /Still at/.test(String(r.text));
  if (s.on === 'kind') return r.kind === s.kind;
  return false;
}

const deadline = Date.now() + (sc.maxMs ?? 240000);
let si = 0; let afterWall = 0; let ended = false;
while (sid && Date.now() < deadline && !(await page.evaluate(() => (window as any).done))) {
  const rs = await rows();
  if (rs.some(r => r.k === 'out-end')) ended = true;
  const s = sc.steps[si];
  if (s) {
    const hit = s.nth
      ? rs.filter(r => r.k === 'out-text' && r.round === s.lot - 1 && r.kind === 'clock' && String(r.text).startsWith('Now at'))[s.nth - 1]
      : rs.find(r => r.wall > afterWall && matches(s, r));
    if (hit && hit.wall > afterWall) {
      const target = hit.wall + s.after;
      const wait = target - Date.now();
      if (wait > 0) await sleep(wait);
      let firedWall = Date.now();
      if (s.do.startsWith('dtmf:')) firedWall = await page.evaluate(d => (window as any).digit(d), s.do.slice(5));
      else if (s.do !== 'none') firedWall = await page.evaluate(n => (window as any).playClip(n), s.do);
      fired.push({ step: si, note: s.note, do: s.do, triggerWall: hit.wall, targetWall: target, firedWall, lateMs: Math.round(firedWall - target) });
      console.log(`step ${si} ${s.do} on ${s.on}${s.price ?? s.kind ?? ''} late ${Math.round(firedWall - target)} ms`);
      afterWall = hit.wall; si++;
      continue;
    }
  }
  if (ended) { await sleep(1500); break; }
  await sleep(120);
}
await page.evaluate(() => (window as any).hangup());
await sleep(1500);
const L = await page.evaluate(() => (window as any).L);
fs.writeFileSync(path.join(a.out, 'scenario.json'), JSON.stringify({ scenario: sc, sid, fired, stepsFired: fired.length,
  stepsTotal: sc.steps.length, browserLog: L }, null, 1));
await browser.close(); srv.close();
console.log('done', sid, `${fired.length}/${sc.steps.length} steps`);
process.exit(sid ? 0 : 2);
