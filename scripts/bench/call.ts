// Places ONE bench call: Voice JS SDK in headless Chrome -> TwiML App -> /voice -> ConversationRelay on the server.
// The account cannot dial its own number (Twilio error 21216), so automated calls use the browser path; the carrier
// (PSTN) hop is checked by a human on a real phone.
// Usage: node scripts/bench/call.ts --out <dir> [--profile baseline] [--probe] [--wav caller.wav] [--digits ms:d,ms:d]
//        [--go-after-ms 11000] [--max-ms 240000]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import twilio from 'twilio';
import puppeteer from 'puppeteer-core';

const { values: a } = parseArgs({ options: {
  out: { type: 'string' }, profile: { type: 'string', default: 'baseline' }, probe: { type: 'boolean', default: false },
  wav: { type: 'string' }, digits: { type: 'string', default: '' }, 'go-after-ms': { type: 'string', default: '11000' },
  'max-ms': { type: 'string', default: '240000' },
} });
if (!a.out) throw new Error('--out required');
fs.mkdirSync(a.out, { recursive: true });
const readEnv = (f: string) => Object.fromEntries(fs.readFileSync(f, 'utf8').split('\n').filter(l => l.includes('=') && !l.startsWith('#'))
  .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const env = readEnv(process.env.TWILIO_ENV_FILE || os.homedir() + '/.config/twilio/twilio.env');
const app = readEnv(process.env.PADDLE_APP_ENV || os.homedir() + '/.config/paddle/app.env').TWIML_APP_SID;
const identity = process.env.BENCH_IDENTITY || 'paddle-bench';

const { AccessToken } = twilio.jwt; const { VoiceGrant } = AccessToken;
const tok = new AccessToken(env.TWILIO_ACCOUNT_SID, env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET, { identity, ttl: 600 });
tok.addGrant(new VoiceGrant({ outgoingApplicationSid: app }));

const here = path.dirname(new URL(import.meta.url).pathname);
const sdk = path.join(here, '../../node_modules/@twilio/voice-sdk/dist/twilio.min.js');
const srv = http.createServer((q, r) => {
  const u = (q.url || '/').split('?')[0];
  if (u === '/') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(fs.readFileSync(path.join(here, 'client.html'))); }
  if (u === '/twilio.min.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(fs.readFileSync(sdk)); }
  if (u === '/caller.wav' && a.wav) { r.writeHead(200, { 'content-type': 'audio/wav' }); return r.end(fs.readFileSync(a.wav)); }
  r.writeHead(404); r.end();
}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const port = (srv.address() as { port: number }).port;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'] });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${port}/`);
const params: Record<string, string> = { profile: a.profile! };
if (a.probe) params.script = 'probe';
await page.evaluate((t, w, p) => (window as any).init(t, w, p), tok.toJwt(), a.wav ? '/caller.wav' : '', params);
for (let i = 0; i < 100 && !(await page.evaluate(() => (window as any).accepted)); i++) await sleep(200);
const sid: string = await page.evaluate(() => (window as any).callSid);
const acceptWall = Date.now();
console.log('callSid', sid);
let goWall: number | null = null;
if (sid) {
  await sleep(Number(a['go-after-ms']));
  const digits = a.digits ? a.digits.split(',').map(s => { const [ms, d] = s.split(':'); return [Number(ms), d]; }) : [];
  goWall = Date.now();
  await page.evaluate(d => (window as any).go(d), digits);
  const end = Date.now() + Number(a['max-ms']);
  while (Date.now() < end && !(await page.evaluate(() => (window as any).done))) await sleep(500);
  await page.evaluate(() => (window as any).hangup());
  await sleep(1000);
}
const L = await page.evaluate(() => (window as any).L);
fs.writeFileSync(path.join(a.out, 'browser.json'), JSON.stringify({ sid, acceptWall, goWall, params, digits: a.digits, log: L }, null, 1));
await browser.close(); srv.close();
console.log('done', sid);
process.exit(sid ? 0 : 2);
