import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startDualRecording, type RecordingDeps } from '../src/recording.ts';

const SID = 'CA' + 'a'.repeat(32);
function deps(responses: Array<{ status: number; body: unknown }>) {
  let t = 0; const calls: { url: string; body: string }[] = [];
  const d: RecordingDeps = {
    now: () => t,
    sleep: async ms => { t += ms; },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      const r = responses.shift() ?? { status: 500, body: {} };
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as typeof fetch,
  };
  return { d, calls };
}
const auth = { accountSid: 'AC' + 'b'.repeat(32), user: 'SK', pass: 'secret' };

test('asks for a dual-channel recording with a completed callback', async () => {
  const { d, calls } = deps([{ status: 201, body: { sid: 'RE1' } }]);
  const r = await startDualRecording(auth, SID, 'https://p.example/recording-status', {}, d);
  assert.equal(r.ok, true); assert.equal(r.sid, 'RE1');
  assert.match(calls[0].url, new RegExp(`/Calls/${SID}/Recordings.json$`));
  assert.match(calls[0].body, /RecordingChannels=dual/);
  assert.match(calls[0].body, /RecordingStatusCallbackEvent=completed/);
});

test('retries every 500 ms while the call is not yet in progress, then succeeds', async () => {
  const notYet = { status: 400, body: { code: 21220, message: 'Call is not in-progress' } };
  const { d } = deps([notYet, notYet, { status: 201, body: { sid: 'RE2' } }]);
  const r = await startDualRecording(auth, SID, 'cb', {}, d);
  assert.equal(r.sid, 'RE2');
  assert.deepEqual(r.attempts.map(a => a.atMs), [0, 500, 1000]);
});

test('gives up after 5 s', async () => {
  const notYet = { status: 400, body: { code: 21220 } };
  const { d } = deps(Array.from({ length: 50 }, () => notYet));
  const r = await startDualRecording(auth, SID, 'cb', {}, d);
  assert.equal(r.ok, false);
  assert.ok(r.attempts.length <= 11 && r.attempts.at(-1)!.atMs <= 5000);
});

test('a permanent 4xx is not retried; a malformed callSid never calls the API', async () => {
  const { d, calls } = deps([{ status: 401, body: { code: 20003 } }]);
  assert.equal((await startDualRecording(auth, SID, 'cb', {}, d)).attempts.length, 1);
  const r = await startDualRecording(auth, 'CAnot-a-sid', 'cb', {}, d);
  assert.equal(r.ok, false); assert.equal(calls.length, 1);
});
