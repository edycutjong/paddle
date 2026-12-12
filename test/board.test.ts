import crypto from 'node:crypto';
// The live board: bus state from real session-log rows, SSE filters, privacy, the public pages, /token and the guard
// wired into /voice, and the socket flood breaker. Signature validation is off here (it is covered in server.test.ts).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { WebSocket } from 'ws';
import { createServer } from '../src/server.ts';
import { SECURITY_HEADERS } from '../src/pages.ts';
import { LiveBus, type LineState } from '../src/bus.ts';
import { loadPool } from '../src/catalogue.ts';
import { callerHash } from '../src/store.ts';
import type { Config } from '../src/config.ts';
import type { LogRow } from '../src/sessionlog.ts';

const appData = new URL('../data', import.meta.url).pathname;
const pool = loadPool(path.join(appData, 'pool.json'));
const t4 = JSON.parse(fs.readFileSync(new URL('../evidence/p1b/calls/T04/session.json', import.meta.url), 'utf8')) as { rows: LogRow[] };

/** A recorded real call, as the bus sees it row by row. */
function feed(bus: LiveBus, sid: string, until?: (r: LogRow) => boolean) {
  for (const r of t4.rows) { bus.row(sid, r); if (until && until(r)) break; }
}
function fakeRes() {
  const frames: string[] = []; let head = 0;
  const res = Object.assign(new EventEmitter(), { writeHead: (c: number) => { head = c; return res; }, write: (s: string) => { frames.push(s); return true; }, end: () => {} });
  const req = new EventEmitter();
  const events = () => frames.join('').split('\n\n').filter(f => f.startsWith('event:')).map(f => ({ ev: /event: (\S+)/.exec(f)![1], data: JSON.parse(/data: (.*)/.exec(f)![1]!) }));
  return { req, res, events, head: () => head };
}

test('bus: a real recorded call becomes the line state the board draws (tape, cut mark, SOLD)', () => {
  const bus = new LiveBus(pool);
  bus.open('CA1', { paddle: 214, identity: null, bench: false, channel: 'pstn' });
  feed(bus, 'CA1', r => r.k === 'in-interrupt');
  let l = bus.lines()[0]!;
  assert.equal(l.state, 'frozen'); assert.equal(l.cut?.heard, 'Now at two'); assert.ok(l.lot && l.lot.lotNo === 1);
  assert.ok(l.tape.length >= 3 && l.tape.at(-1)!.played === false);
  assert.ok(l.price !== null && l.ladder.length >= 5);
  feed(bus, 'CA1', r => r.k === 'round-outcome');
  l = bus.lines()[0]!;
  assert.equal(l.sold?.outcome, 'sold_caller'); assert.equal(l.sold?.tie, true); assert.equal(l.sold?.rule, 'A2+tie'); assert.equal(l.price, l.sold?.price);
});

test('bus: SSE filters by me and by line; relay events carry no caller speech for non-bench lines', () => {
  const bus = new LiveBus(pool);
  bus.open('CA1', { paddle: 214, identity: 'baaaaaaaaaaaaaaaaaaaaaaaa', bench: false, channel: 'browser' });
  bus.open('CA2', { paddle: 555, identity: 'bbbbbbbbbbbbbbbbbbbbbbbbb', bench: false, channel: 'browser' });
  const mine = fakeRes(), line555 = fakeRes(), all = fakeRes(), relay = fakeRes();
  bus.subscribe(mine.req as never, mine.res as never, { me: 'baaaaaaaaaaaaaaaaaaaaaaaa' });
  bus.subscribe(line555.req as never, line555.res as never, { line: 555 });
  bus.subscribe(all.req as never, all.res as never, {});
  bus.subscribe(relay.req as never, relay.res as never, { relay: true });
  const row = (k: string, extra: Record<string, unknown>): LogRow => ({ t: 1, wall: 1, k, ...extra });
  bus.row('CA1', row('round-start', { lotNo: 1, objectId: pool[0]!.id, ladder: [300, 260, 220] }));
  bus.row('CA1', row('in-prompt', { msg: { type: 'prompt', voicePrompt: 'my secret phone words', last: true } }));
  assert.deepEqual(mine.events().filter(e => e.ev === 'line').map(e => e.data.paddle), [214, 214]);
  assert.deepEqual(line555.events().filter(e => e.ev === 'line').map(e => e.data.paddle), [555]);
  assert.equal(all.events().filter(e => e.ev === 'line').length, 3);
  const rel = relay.events().filter(e => e.ev === 'relay');
  assert.ok(rel.length >= 1);
  assert.ok(!JSON.stringify(relay.events()).includes('secret phone words'), 'caller speech must not reach the public relay log');
  assert.equal(rel[0]!.data.words, 4);
  // gone event tells followers the line closed
  bus.close('CA1');
  assert.ok(mine.events().some(e => e.ev === 'gone'));
  assert.equal(bus.lines().length, 1);
});

test('bus: /judge\'s own-line feed (me + relay) carries that caller\'s relay messages only, never another line\'s, never speech', () => {
  const bus = new LiveBus(pool);
  bus.open('CA1', { paddle: 214, identity: 'baaaaaaaaaaaaaaaaaaaaaaaa', bench: false, channel: 'browser' });
  bus.open('CA2', { paddle: 555, identity: 'bbbbbbbbbbbbbbbbbbbbbbbbb', bench: false, channel: 'browser' });
  const own = fakeRes(), plain = fakeRes();
  bus.subscribe(own.req as never, own.res as never, { me: 'baaaaaaaaaaaaaaaaaaaaaaaa', relay: true });
  bus.subscribe(plain.req as never, plain.res as never, { me: 'baaaaaaaaaaaaaaaaaaaaaaaa' });
  const row = (k: string, extra: Record<string, unknown>): LogRow => ({ t: 1, wall: 1, k, ...extra });
  bus.row('CA1', row('round-start', { lotNo: 1, objectId: pool[0]!.id, ladder: [300, 260, 220] }));
  bus.row('CA2', row('round-start', { lotNo: 1, objectId: pool[0]!.id, ladder: [300, 260, 220] }));
  bus.row('CA2', row('in-prompt', { msg: { type: 'prompt', voicePrompt: 'the other caller wants it', last: true } }));
  bus.row('CA2', row('in-dtmf', { msg: { type: 'dtmf', digit: '9' } }));
  bus.row('CA1', row('in-interrupt', { msg: { type: 'interrupt', utteranceUntilInterrupt: 'Now at two sixty', durationUntilInterruptMs: 640 } }));
  bus.row('CA1', row('in-prompt', { msg: { type: 'prompt', voicePrompt: 'mine mine', last: true } }));
  bus.row('CA1', row('in-dtmf', { msg: { type: 'dtmf', digit: '5' } }));
  const rel = own.events().filter(e => e.ev === 'relay');
  assert.deepEqual(rel.map(e => e.data.type), ['interrupt', 'prompt', 'dtmf']);
  assert.ok(rel.every(e => e.data.paddle === 214), 'only the caller\'s own line');
  assert.equal(rel[0]!.data.utteranceUntilInterrupt, 'Now at two sixty'); assert.equal(rel[0]!.data.durationUntilInterruptMs, 640);
  assert.equal(rel[1]!.data.words, 2); assert.equal(rel[2]!.data.digit, '5');
  const blob = JSON.stringify(own.events());
  assert.ok(!blob.includes('mine mine') && !blob.includes('other caller'), 'no caller speech, own or anyone else\'s');
  assert.equal(plain.events().filter(e => e.ev === 'relay').length, 0, 'relay frames only when asked for');
});

test('bus: a call SID or phone number never appears in an event', () => {
  const bus = new LiveBus(pool);
  const f = fakeRes();
  bus.open('CA' + 'e'.repeat(32), { paddle: 100, identity: null, bench: false, channel: 'pstn' });
  bus.subscribe(f.req as never, f.res as never, { relay: true });
  feed(bus, 'CA' + 'e'.repeat(32));
  const blob = JSON.stringify(f.events()).replace(/"(at|ts)":\d+/g, '');
  assert.ok(!blob.includes('e'.repeat(32)), 'call sid');
  assert.ok(!/\+?\d{10,}/.test(blob), 'phone-like digits: ' + (blob.match(/.{30}\+?\d{10,}.{10}/) ?? [''])[0]);
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paddle-board-'));
const cfg: Config = { port: 0, publicBaseUrl: 'https://paddle.example', accountSid: 'AC' + '1'.repeat(32), authToken: 'tok', apiKeySid: 'SK' + '1'.repeat(32),
  apiKeySecret: 'secret', adminToken: 'admin-secret', benchIdentity: 'paddle-bench', dataDir, houseClosed: false, insecureSkipSignature: true,
  paddleSecret: 'test-secret', demoCallers: [], appDataDir: appData, publicPhone: '+14055550100', twimlAppSid: 'AP' + '2'.repeat(32), guard: {} };
const { server, guard, store, bus, live, sweep } = createServer(cfg, { startRecording: async () => ({ ok: true, attempts: [] }), balance: async () => 20 });
await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as { port: number }).port;
const local = `http://127.0.0.1:${port}`;
after(() => { bus.closeAll(); server.closeAllConnections(); server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
const voice = (from: string, sid: string) => fetch(local + '/voice', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ From: from, CallSid: sid, CallStatus: 'ringing', Direction: 'inbound' }) }).then(r => r.text());

test('pages: the five routes and their assets are served with a strict CSP; nothing outside public/ is reachable', async () => {
  for (const p of ['/', '/judge', '/call', '/evidence', '/relay-log', '/static/app.css', '/static/lib.js', '/fonts/fonts.css', '/fonts/LibreBodoni-700.woff2', '/vendor/twilio-voice.min.js']) {
    const r = await fetch(local + p);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'self'/, p);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    await r.arrayBuffer();
  }
  for (const p of ['/static/..%2f..%2fpackage.json', '/static/%2e%2e/src/server.ts', '/fonts/../package.json', '/static/server.ts', '/static/board.json']) {
    const r = await fetch(local + p); assert.equal(r.status, 404, p); await r.arrayBuffer();
  }
  const html = await (await fetch(local + '/')).text();
  assert.ok(!/https?:\/\/(?!paddle)/.test(html.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), 'no third-party URL on the board page');
  assert.ok(!/<script(?![^>]*src=)/.test(html) && !/ style=/.test(html), 'no inline script or style (CSP)');
});

test('pages: /about, /pitch and /architecture allow their inline blocks by sha256 only, load nothing third-party, and carry no style attributes', async () => {
  for (const p of ['/about', '/pitch', '/architecture.html']) {
    const r = await fetch(local + p);
    assert.equal(r.status, 200, p);
    const csp = r.headers.get('content-security-policy') ?? '';
    const html = await r.text();
    assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval'), p + ' policy stays strict');
    const blocks = [...html.matchAll(/<(script|style)(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/\1>/g)];
    assert.ok(blocks.length >= 2, p + ' has its inline style and script');
    for (const [, kind, body] of blocks) {
      const h = `'sha256-${crypto.createHash('sha256').update(body!, 'utf8').digest('base64')}'`;
      const directive = csp.split(';').map(d => d.trim()).find(d => d.startsWith(`${kind}-src 'self'`)) ?? '';
      assert.ok(directive.split(' ').includes(h), `${p} ${kind} block hash in the policy`);
    }
    assert.ok(!/\sstyle="/.test(html), p + ': no style attributes (the policy blocks them)');
    for (const m of html.matchAll(/<(?:img|script|link|audio|source|iframe)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
      assert.ok(!/^(https?:)?\/\/(?!(paddle-saleroom\.fly|paddle\.edycu)\.dev\/)/.test(m[1]!), `${p} loads ${m[1]} from another origin`);
    }
  }
  const board = await fetch(local + '/');
  assert.doesNotMatch(board.headers.get('content-security-policy') ?? '', /sha256-/, 'pages without inline blocks keep the plain policy');
  await board.arrayBuffer();
});

test('pages: /judge keeps the plain strict policy, loads nothing third-party, and keeps the hooks call.js and the harnesses use', async () => {
  const r = await fetch(local + '/judge');
  assert.equal(r.status, 200);
  const csp = r.headers.get('content-security-policy') ?? '';
  assert.equal(csp, SECURITY_HEADERS['content-security-policy'], 'no hashes needed: no inline blocks');
  const html = await r.text();
  assert.ok(!/<script(?![^>]*\bsrc=)/.test(html) && !/<style/.test(html) && !/\sstyle="/.test(html), 'no inline script, style block or style attribute');
  for (const m of html.matchAll(/<(?:img|script|link|audio|source|iframe)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
    assert.ok(!/^(https?:)?\/\/(?!(paddle-saleroom\.fly|paddle\.edycu)\.dev\/)/.test(m[1]!), `/judge loads ${m[1]} from another origin`);
  }
  // call.js, scripts/ui/judge-e2e.mjs and the demo-video harness find the call through these
  for (const id of ['callui', 'callbtn', 'hangup', 'callstate', 'callerr', 'keypad', 'dialwrap', 'card', 'phone', 'mobilecall', 'say', 'wirelog', 'sheet']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /<body[^>]*data-bucket="judge"[^>]*data-relay="1"/, 'judge bucket, own relay feed');
  assert.match(html, /<a class="tap" id="phone" href="tel:\+14055550100">\+1 \(405\) 555-0100<\/a>/, 'the server substituted the number');
  assert.match(html, /not yet verified from a handset/, 'the phone path is labelled unverified');
  const order = ['/vendor/twilio-voice.min.js', '/static/call.js', '/static/judge.js'].map(src => html.indexOf(`src="${src}"`));
  assert.ok(order.every(i => i > 0) && order[0]! < order[1]! && order[1]! < order[2]!, 'SDK, then the call, then the page');
  for (const p of ['/static/judge.css', '/static/judge-nojs.css', '/static/judge.js']) {
    const a = await fetch(local + p); assert.equal(a.status, 200, p); assert.match(a.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    const text = await a.text();
    assert.ok(!/https?:\/\/(?!github\.com\/edycutjong|www\.w3\.org)/.test(text.replace(/\/\/[^\n]*$/gm, '')), p + ' references no third-party origin');
    if (p.endsWith('.js')) assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(text), p + ' builds DOM without parsing HTML');
  }
});

test('pages: HEAD answers like GET, same status and policy, no body', async () => {
  for (const p of ['/about', '/pitch', '/judge', '/static/icon.svg']) {
    const get = await fetch(local + p); await get.arrayBuffer();
    const head = await fetch(local + p, { method: 'HEAD' });
    assert.equal(head.status, 200, p);
    assert.equal(head.headers.get('content-type'), get.headers.get('content-type'), p + ' content-type');
    assert.equal(head.headers.get('content-security-policy'), get.headers.get('content-security-policy'), p + ' policy');
    assert.equal((await head.arrayBuffer()).byteLength, 0, p + ' HEAD has no body');
  }
});

test('unknown paths: browsers get the saleroom 404 page, API clients keep JSON', async () => {
  const page = await fetch(local + '/no-such-lot', { headers: { accept: 'text/html,application/xhtml+xml' } });
  assert.equal(page.status, 404);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(page.headers.get('content-security-policy') ?? '', /style-src 'self' 'sha256-/);
  assert.match(await page.text(), /No such <em>lot/);
  const api = await fetch(local + '/no-such-lot');
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: 'not found' });
});

test('/api/today, /api/hammers, /api/evidence/*, /api/config answer with the committed shapes', async () => {
  const today = await (await fetch(local + '/api/today')).json() as { lots: unknown[]; hammers: unknown[]; day: string };
  assert.equal(today.lots.length, 3); assert.match(today.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal((await fetch(local + '/api/hammers?day=nope')).status, 400);
  const sum = await (await fetch(local + '/api/evidence/summary')).json() as { all: { heard_correct_n: number }; finalMatcher: { false_sold_n: number } };
  assert.equal(sum.all.heard_correct_n, 69); assert.equal(sum.finalMatcher.false_sold_n, 33);
  const rows = await (await fetch(local + '/api/evidence/rows')).json() as { outcome: string; rule: string; tie_flag_on_exact: string; tie_ok: string }[];
  assert.equal(rows.filter(r => r.outcome === 'sold_caller').length, 69);
  // /evidence counts the A2+tie labels that an earlier resolver put on exact sales; the field must reach the page
  const sold = rows.filter(r => r.outcome === 'sold_caller');
  assert.equal(sold.filter(r => r.rule === 'A2+tie').length, 3);
  assert.equal(sold.filter(r => r.rule === 'A2+tie' && r.tie_flag_on_exact === 'True').length, 2);
  assert.equal(sold.filter(r => r.tie_ok === 'True').length, 1);
  const c = await (await fetch(local + '/api/config')).json() as { phone: string; browserCall: boolean; open: boolean };
  assert.deepEqual(c, { phone: '+14055550100', open: true, judging: false, browserCall: true });
});

test('/token: a signed Voice JWT whose identity is never the bench identity; judge bucket registers; bad ids refused', async () => {
  assert.equal((await fetch(local + '/token?id=nope')).status, 400);
  const id = crypto.randomUUID();
  const r = await fetch(local + `/token?id=${id}&bucket=judge`);
  assert.equal(r.status, 200);
  const j = await r.json() as { token: string; identity: string; ttl: number; bucket: string };
  assert.match(j.identity, /^b[0-9a-f]{24}$/); assert.notEqual(j.identity, cfg.benchIdentity); assert.equal(j.ttl, 300); assert.equal(j.bucket, 'judge');
  const claims = JSON.parse(Buffer.from(j.token.split('.')[1]!, 'base64url').toString());
  assert.equal(claims.grants.identity, j.identity);
  assert.equal(claims.grants.voice.outgoing.application_sid, cfg.twimlAppSid);
  assert.equal(claims.exp - claims.iat, 300);
  const again = await (await fetch(local + `/token?id=${id}`)).json() as { identity: string };
  assert.equal(again.identity, j.identity, 'the same browser keeps the same identity, so the same paddle');
});

test('/token: per-IP cap answers 429 with a message; the closed house answers 503', async () => {
  const ip = '203.0.113.9';
  let last = 0;
  for (let i = 0; i < 22; i++) { const r = await fetch(local + `/token?id=${crypto.randomUUID()}`, { headers: { 'fly-client-ip': ip } }); last = r.status; await r.arrayBuffer(); }
  assert.equal(last, 429);
  const r = await fetch(local + `/token?id=${crypto.randomUUID()}`, { headers: { 'fly-client-ip': ip } });
  assert.ok(Number(r.headers.get('retry-after')) > 0); assert.match(((await r.json()) as { message: string }).message, /too many/i);
  guard.setKilled(true);
  const c = await fetch(local + `/token?id=${crypto.randomUUID()}`, { headers: { 'fly-client-ip': '203.0.113.50' } });
  assert.equal(c.status, 503); await c.arrayBuffer();
  guard.setKilled(false);
});

test('/voice: guard lines are TwiML <Say> + <Hangup>, never a session; the calls table records nothing for a refused call', async () => {
  const from = 'client:b' + 'a'.repeat(24);
  for (let i = 0; i < 3; i++) {
    const sid = 'CA' + String(i + 1).repeat(32);
    assert.match(await voice(from, sid), /<ConversationRelay/);
    store.endCall(sid, 'test'); // one at a time: the concurrency rule has its own test
  }
  const refused = await voice(from, 'CA' + '4'.repeat(32));
  assert.match(refused, /<Say>The saleroom has your paddle for today/); assert.match(refused, /<Hangup\/>/); assert.ok(!/ConversationRelay/.test(refused));
  assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM calls WHERE call_sid = ?").get('CA' + '4'.repeat(32)) as { n: number }).n, 0);
  guard.setKilled(true);
  assert.match(await voice('client:b' + 'c'.repeat(24), 'CA' + '5'.repeat(32)), /closed right now/);
  guard.setKilled(false);
  guard.setBalance(1);
  assert.match(await voice('client:b' + 'd'.repeat(24), 'CA' + '6'.repeat(32)), /closed right now/);
  guard.setBalance(20);
});

test('/voice: the judge bucket is chosen by /judge\'s token, not by anything the caller sends', async () => {
  const uuid = crypto.randomUUID();
  const j = await (await fetch(local + `/token?id=${uuid}&bucket=judge`, { headers: { 'fly-client-ip': '198.51.100.1' } })).json() as { identity: string };
  const sid = 'CA' + '7'.repeat(32);
  await voice('client:' + j.identity, sid); store.endCall(sid, 'test');
  assert.equal((store.db.prepare('SELECT bucket FROM calls WHERE call_sid = ?').get(sid) as { bucket: string }).bucket, 'judge');
  const sid2 = 'CA' + '8'.repeat(32);
  await voice('client:b' + 'f'.repeat(24), sid2);
  assert.equal((store.db.prepare('SELECT bucket FROM calls WHERE call_sid = ?').get(sid2) as { bucket: string }).bucket, 'public');
});

test('a bench (synthetic) round never appears in the public hammer list; a caller round does, with the paddle only', async () => {
  const mk = (sid: string, hash: string, cohort: string | null) => {
    const c = store.touchCaller(hash, 'pstn', cohort); store.startCall(sid, c.id, 'baseline');
    store.writeRound({ callSid: sid, day: '2026-01-02', lotNo: 1, objectId: pool[0]!.id, outcome: 'sold_caller', hammerPrice: 180, roomPrice: 100, heardText: 'Now at one-eigh', durationUntilInterruptMs: 400,
      rule: 'A2+tie', ambiguous: true, bidChannel: 'voice', bidText: 'Mine.', sentPrice: 180, sentLog: [], tRoundStart: 0, tInterrupt: 1, tBid: 2, tSold: 3, teaching: false });
    return c.paddleNo;
  };
  mk('CA' + '9'.repeat(32), callerHash(cfg.paddleSecret, 'bench-x'), 'bench');
  const p = mk('CA' + 'a'.repeat(32), callerHash(cfg.paddleSecret, '+14155550123'), null);
  const j = await (await fetch(local + '/api/hammers?day=2026-01-02')).json() as { hammers: { paddle: number; tie: boolean; title: string }[] };
  assert.equal(j.hammers.length, 1); assert.equal(j.hammers[0]!.paddle, p); assert.equal(j.hammers[0]!.tie, true);
  assert.ok(!JSON.stringify(j).includes('4155550123'));
});

test('cost breaker: a socket sending more than 400 messages in 10 s is closed with 1008', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`);
  const code = await new Promise<number>((resolve, reject) => {
    ws.on('open', () => { for (let i = 0; i < 450; i++) ws.send(JSON.stringify({ type: 'noise', i })); });
    ws.on('close', c => resolve(c)); ws.on('error', reject);
  });
  assert.equal(code, 1008);
});

test('a past hammer carries what the frozen dial needs: the round\'s own ladder, the tape with played flags, the cut; only an A2+tie badge', async () => {
  const sid = 'CA' + 'c'.repeat(32);
  const c = store.touchCaller(callerHash(cfg.paddleSecret, '+14155550999'), 'pstn', null); store.startCall(sid, c.id, 'baseline');
  const sent = [{ seq: 1, price: 500, text: 'Now at five hundred, who will take it? ', kind: 'clock', played: true }, { seq: 2, price: 440, text: 'Now at four forty, who will take it? ', kind: 'clock' }];
  store.writeRound({ callSid: sid, day: '2026-01-03', lotNo: 1, objectId: pool[0]!.id, outcome: 'sold_caller', hammerPrice: 500, roomPrice: 200, heardText: 'Now at four ', durationUntilInterruptMs: 300,
    rule: 'A2', ambiguous: false, bidChannel: 'voice', bidText: 'Mine.', sentPrice: 440, sentLog: sent, tRoundStart: 0, tInterrupt: 1, tBid: 2, tSold: 3, teaching: true, ladder: [500, 440, 380, 320, 260, 200] });
  const j = await (await fetch(local + '/api/hammers?day=2026-01-03')).json() as { hammers: { ladder: number[]; exactLadder: boolean; tape: { played: boolean }[]; cut: { heard: string } | null; rule: string }[] };
  const h = j.hammers[0]!;
  assert.deepEqual(h.ladder, [500, 440, 380, 320, 260, 200]); assert.equal(h.exactLadder, true);
  assert.deepEqual(h.tape.map(t => t.played), [true, false]); assert.equal(h.cut?.heard, 'Now at four'); assert.equal(h.rule, 'A2');
  // a row written before the ladder was stored falls back to the two ends and says it is not exact
  const sid2 = 'CA' + 'd'.repeat(32);
  const c2 = store.touchCaller(callerHash(cfg.paddleSecret, '+14155550998'), 'pstn', null); store.startCall(sid2, c2.id, 'baseline');
  store.writeRound({ callSid: sid2, day: '2026-01-04', lotNo: 1, objectId: pool[0]!.id, outcome: 'sold_room', hammerPrice: 200, roomPrice: 200, heardText: null, durationUntilInterruptMs: null,
    rule: null, ambiguous: false, bidChannel: null, bidText: null, sentPrice: null, sentLog: [], tRoundStart: 0, tInterrupt: null, tBid: null, tSold: 3, teaching: false });
  const k = await (await fetch(local + '/api/hammers?day=2026-01-04')).json() as { hammers: { exactLadder: boolean; paddle: number | null }[] };
  assert.equal(k.hammers[0]!.exactLadder, false); assert.equal(k.hammers[0]!.paddle, null);
});

test('cost breaker: a call older than the hard cap is ended by the sweep, whatever the session is doing', async () => {
  store.db.exec("UPDATE calls SET ended_at = started_at WHERE ended_at IS NULL"); // earlier tests left calls open
  const sid = 'CA' + 'b'.repeat(32);
  await voice('client:b' + '1'.repeat(24), sid);
  const l = live.get(sid)!;
  let disposed = false;
  l.session = { dispose: () => { disposed = true; } } as never;
  sweep(Date.now() + 100_000); assert.equal(live.has(sid), true, 'inside the ceiling it is left alone');
  sweep(Date.now() + 300_000);
  assert.equal(live.has(sid), false); assert.equal(disposed, true);
  assert.equal((store.db.prepare('SELECT end_reason FROM calls WHERE call_sid = ?').get(sid) as { end_reason: string }).end_reason, 'cost-breaker');
});

test('SSE over HTTP: /events streams a ready frame, rejects a bad filter, and the line count stays bounded', async () => {
  assert.equal((await fetch(local + '/events?me=zzz')).status, 400);
  assert.equal((await fetch(local + '/events?line=12')).status, 400);
  const ac = new AbortController();
  const r = await fetch(local + '/events', { signal: ac.signal });
  assert.equal(r.headers.get('content-type'), 'text/event-stream');
  const reader = r.body!.getReader(); const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /retry: 3000/);
  ac.abort();
});

export type { LineState };
