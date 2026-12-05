// Starts the dual-channel recording via the Recordings REST API once the ConversationRelay socket is up.
// At /voice time an inbound call is not yet in progress, and the setup message may still report callStatus RINGING,
// so the POST is retried every 500 ms for up to 5 s. Every attempt is returned so the session log keeps the evidence.

export interface RecordingAttempt { atMs: number; status: number; code?: number; message?: string }
export interface RecordingResult { ok: boolean; sid?: string; attempts: RecordingAttempt[] }

export interface RecordingDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const realDeps: RecordingDeps = {
  fetch: (...a) => fetch(...a),
  sleep: ms => new Promise(r => setTimeout(r, ms)),
  now: () => performance.now(),
};

export interface RecordingAuth { accountSid: string; user: string; pass: string }

export async function startDualRecording(auth: RecordingAuth, callSid: string, statusCallback: string,
  opts: { retryEveryMs?: number; giveUpAfterMs?: number } = {}, deps: RecordingDeps = realDeps): Promise<RecordingResult> {
  if (!/^CA[0-9a-f]{32}$/.test(callSid)) return { ok: false, attempts: [{ atMs: 0, status: 0, message: 'bad callSid' }] };
  const every = opts.retryEveryMs ?? 500;
  const limit = opts.giveUpAfterMs ?? 5000;
  const url = `https://api.twilio.com/2010-04-01/Accounts/${auth.accountSid}/Calls/${callSid}/Recordings.json`;
  const body = new URLSearchParams({
    RecordingChannels: 'dual',
    RecordingTrack: 'both',
    RecordingStatusCallback: statusCallback,
    RecordingStatusCallbackEvent: 'completed',
  });
  const headers = {
    authorization: 'Basic ' + Buffer.from(`${auth.user}:${auth.pass}`).toString('base64'),
    'content-type': 'application/x-www-form-urlencoded',
  };
  const t0 = deps.now();
  const attempts: RecordingAttempt[] = [];
  for (;;) {
    const atMs = Math.round(deps.now() - t0);
    try {
      const r = await deps.fetch(url, { method: 'POST', headers, body });
      const j = await r.json().catch(() => ({})) as { sid?: string; code?: number; message?: string };
      attempts.push({ atMs, status: r.status, code: j.code, message: j.message });
      if (r.ok && j.sid) return { ok: true, sid: j.sid, attempts };
      // 4xx other than "call not in progress" will not fix itself by retrying.
      if (r.status >= 400 && r.status < 500 && j.code !== 21220 && r.status !== 409 && r.status !== 404) {
        return { ok: false, attempts };
      }
    } catch (e) {
      attempts.push({ atMs, status: 0, message: String(e) });
    }
    if (deps.now() - t0 + every > limit) return { ok: false, attempts };
    await deps.sleep(every);
  }
}
