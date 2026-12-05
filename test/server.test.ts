// Integration: the real HTTP server and WebSocket upgrade on a random port, with real signature validation.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createServer } from '../src/server.ts';
import { sign } from '../src/signature.ts';
import type { Config } from '../src/config.ts';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paddle-test-'));
const cfg: Config = { port: 0, publicBaseUrl: 'https://paddle.example', accountSid: 'AC' + '1'.repeat(32), authToken: 'tok',
  apiKeySid: '', apiKeySecret: '', adminToken: 'admin-secret', benchIdentity: 'paddle-bench', dataDir, houseClosed: false,
  insecureSkipSignature: false, paddleSecret: 'test-secret', demoCallers: [], appDataDir: new URL('../data', import.meta.url).pathname,
  publicPhone: '+15550100', twimlAppSid: 'AP' + '2'.repeat(32), guard: {} };
const recordingCalls: string[] = [];
const { server, live } = createServer(cfg, { startRecording: async (_a, callSid) => { recordingCalls.push(callSid); return { ok: true, sid: 'RE' + '0'.repeat(32), attempts: [{ atMs: 0, status: 201 }] }; } });
await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
const port = (server.address() as { port: number }).port;
const local = `http://127.0.0.1:${port}`;
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function postForm(p: string, params: Record<string, string>, sig?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (sig !== undefined) headers['x-twilio-signature'] = sig;
  return fetch(local + p, { method: 'POST', headers, body: new URLSearchParams(params) });
}
const CALL = 'CA' + 'f'.repeat(32);

test('/voice with a valid signature returns ConversationRelay TwiML pointing at the public wss URL', async () => {
  const params = { CallSid: CALL, From: '+15551234567', CallStatus: 'ringing', Direction: 'inbound' };
  const r = await postForm('/voice', params, sign('tok', 'https://paddle.example/voice', params));
  assert.equal(r.status, 200);
  const x = await r.text();
  assert.match(x, /<ConversationRelay url="wss:\/\/paddle\.example\/relay"/);
  assert.match(x, /<Parameter name="mode" value="public"\/>/);
});

test('/voice rejects a missing, forged or wrong-URL signature with 403', async () => {
  const params = { CallSid: CALL, From: '+15551234567' };
  assert.equal((await postForm('/voice', params)).status, 403);
  assert.equal((await postForm('/voice', params, 'forged')).status, 403);
  assert.equal((await postForm('/voice', params, sign('tok', `${local}/voice`, params))).status, 403, 'internal URL is not what Twilio signs');
});

test('only the bench identity may pick a probe profile', async () => {
  const bench = { CallSid: CALL, From: 'client:paddle-bench', profile: 'no-failover', script: 'probe' };
  const x1 = await (await postForm('/voice', bench, sign('tok', 'https://paddle.example/voice', bench))).text();
  assert.doesNotMatch(x1, /Failover/); assert.match(x1, /value="probe"/);
  const other = { ...bench, From: 'client:someone' };
  const x2 = await (await postForm('/voice', other, sign('tok', 'https://paddle.example/voice', other))).text();
  assert.match(x2, /<Failover>/, 'everyone else gets the baseline'); assert.match(x2, /value="public"/);
});

test('the WebSocket handshake is refused without a valid signature', async () => {
  for (const headers of [{}, { 'x-twilio-signature': 'forged' }]) {
    const code = await new Promise<number>(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`, { headers });
      ws.on('unexpected-response', (_q, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => { ws.close(); resolve(101); });
      ws.on('error', () => resolve(-1));
    });
    assert.equal(code, 403);
  }
});

test('a signed handshake opens a session; setup is logged and the admin API serves it', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`, { headers: { 'x-twilio-signature': sign('tok', 'wss://paddle.example/relay', {}) } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  // callSid not CA-shaped → server closes; then a proper setup.
  ws.send(JSON.stringify({ type: 'setup', callSid: CALL, from: '+15551234567', callStatus: 'RINGING', customParameters: { mode: 'public' } }));
  ws.send(JSON.stringify({ type: 'agentSpeaking', value: 'off' }));
  const first = await new Promise<Record<string, unknown>>(res => ws.once('message', d => res(JSON.parse(String(d)))));
  assert.equal(first.type, 'text');
  ws.close();
  assert.equal((await fetch(`${local}/admin/session?callSid=${CALL}`)).status, 401);
  const r = await fetch(`${local}/admin/session?callSid=${CALL}`, { headers: { authorization: 'Bearer admin-secret' } });
  const j = await r.json() as { rows: { k: string; msg?: { from?: string } }[] };
  const setup = j.rows.find(x => x.k === 'in-setup')!;
  assert.equal(setup.msg!.from, '[number]', 'phone numbers never enter the session log');
  assert.ok(j.rows.some(x => x.k === 'recording-requested'), 'recording requested at setup');
  assert.deepEqual(recordingCalls, [CALL], 'exactly one recording per call');
});

test('/healthz', async () => {
  const j = await (await fetch(`${local}/healthz`)).json() as { ok: boolean; relay: string };
  assert.equal(j.ok, true); assert.equal(j.relay, 'wss://paddle.example/relay');
});

test('a status callback after the call ended is logged to its file without re-creating a live entry', async () => {
  const sid = 'CA' + '7'.repeat(32);
  const params = { CallSid: sid, RecordingStatus: 'completed' };
  const r = await postForm('/recording-status', params, sign('tok', 'https://paddle.example/recording-status', params));
  assert.equal(r.status, 204);
  assert.equal(live.has(sid), false, 'nothing would ever delete it');
  await new Promise(res => setTimeout(res, 50));
  assert.match(fs.readFileSync(path.join(dataDir, 'sessions', `${sid}.jsonl`), 'utf8'), /recording-status/);
});

test('the house log keeps at most 500 rows in memory however many unsigned requests arrive', async () => {
  for (let i = 0; i < 520; i++) await postForm('/voice', { CallSid: CALL });
  const h = await (await fetch(local + '/admin/house', { headers: { authorization: 'Bearer admin-secret' } })).json() as { dropped: number; rows: unknown[] };
  assert.equal(h.rows.length, 500);
  assert.ok(h.dropped >= 20);
});

test('a socket replaced by a reconnect closes late: the resumed call is not suspended or disposed', async () => {
  const sid = 'CA' + '9'.repeat(32);
  const open = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/relay`, { headers: { 'x-twilio-signature': sign('tok', 'wss://paddle.example/relay', {}) } });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    return ws;
  };
  const a = await open();
  a.send(JSON.stringify({ type: 'setup', callSid: sid, customParameters: { mode: 'public' } }));
  await new Promise(res => setTimeout(res, 50));
  const b = await open();
  b.send(JSON.stringify({ type: 'setup', callSid: sid, connectionType: 'reconnect', customParameters: { mode: 'public' } }));
  await new Promise(res => setTimeout(res, 50));
  a.send(JSON.stringify({ type: 'dtmf', digit: '1' })); // a late message on the replaced socket
  await new Promise(res => setTimeout(res, 50));
  assert.ok(!live.get(sid)!.log.rows.some(r => r.k === 'in-dtmf'), 'the replaced socket no longer drives the call');
  b.send(JSON.stringify({ type: 'dtmf', digit: '2' }));
  await new Promise(res => setTimeout(res, 50));
  assert.ok(live.get(sid)!.log.rows.some(r => r.k === 'in-dtmf'), 'the current socket does');
  a.close(); // the old socket's close arrives after the reconnect
  await new Promise(res => setTimeout(res, 100));
  const l = live.get(sid)!;
  assert.equal(l.disposeTimer, null, 'no dispose armed for the live call');
  assert.ok(l.out.ws, 'the call still has its socket');
  assert.ok(l.log.rows.some(r => r.k === 'ws-close' && r.current === false));
  b.close();
  await new Promise(res => setTimeout(res, 100));
  assert.ok(live.get(sid)?.disposeTimer, 'closing the current socket arms the dispose');
  clearTimeout(live.get(sid)!.disposeTimer!); live.get(sid)?.session?.dispose(); live.delete(sid);
});
