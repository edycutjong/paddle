// Paddle server: Twilio webhooks + the ConversationRelay WebSocket, plain node:http + ws (as in Twilio's examples).
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { loadConfig, relayUrl, type Config } from './config.ts';
import { relayTwiml, sayHangupTwiml, isProfile, CLOSED_LINE, type Profile } from './twiml.ts';
import { validWebhook, validHandshake, signedUrl } from './signature.ts';
import { startDualRecording } from './recording.ts';
import { SessionLog, readSessionFile, stamp, scrub } from './sessionlog.ts';
import { RelaySession, PUBLIC_PLAN, probePlan, type Outbound } from './relay.ts';

interface Live {
  log: SessionLog;
  session: RelaySession | null;
  out: { ws: WebSocket | null };
  recordingSid: string | null;
  disposeTimer: NodeJS.Timeout | null;
}

export interface ServerDeps { startRecording: typeof startDualRecording }

export function createServer(cfg: Config, deps: ServerDeps = { startRecording: startDualRecording }) {
  const sessionsDir = path.join(cfg.dataDir, 'sessions');
  const live = new Map<string, Live>();
  const houseLog = new SessionLog(null, 'house');
  const started = Date.now();

  function liveFor(callSid: string): Live {
    let l = live.get(callSid);
    if (!l) {
      l = { log: new SessionLog(sessionsDir, callSid), session: null, out: { ws: null }, recordingSid: null, disposeTimer: null };
      live.set(callSid, l);
    }
    return l;
  }

  function readBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []; let n = 0;
      req.on('data', (c: Buffer) => { n += c.length; if (n > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  const send = (res: http.ServerResponse, code: number, type: string, body: string) => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  const json = (res: http.ServerResponse, code: number, o: unknown) => send(res, code, 'application/json', JSON.stringify(o));

  function adminOk(req: http.IncomingMessage): boolean {
    if (!cfg.adminToken) return false;
    const got = Buffer.from(String(req.headers.authorization || ''));
    const want = Buffer.from(`Bearer ${cfg.adminToken}`);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  /** Validates a Twilio form-POST webhook; returns its params, or null after answering 403. */
  async function twilioForm(req: http.IncomingMessage, res: http.ServerResponse, pathAndQuery: string) {
    const raw = await readBody(req);
    const params = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;
    const sig = req.headers['x-twilio-signature'] as string | undefined;
    const ok = cfg.insecureSkipSignature || validWebhook(cfg.authToken, sig, signedUrl(cfg.publicBaseUrl, pathAndQuery), params);
    if (!ok) {
      houseLog.add('signature-rejected', { path: pathAndQuery.split('?')[0], hasSignature: Boolean(sig) });
      console.log(JSON.stringify({ k: 'signature-rejected', path: pathAndQuery.split('?')[0], hasSignature: Boolean(sig) }));
      send(res, 403, 'text/plain', 'invalid signature');
      return null;
    }
    return params;
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://internal');
    const pq = u.pathname + u.search;
    try {
      if (req.method === 'GET' && u.pathname === '/healthz') {
        return json(res, 200, { ok: true, uptimeS: Math.round((Date.now() - started) / 1000), liveCalls: live.size,
          version: process.env.GIT_SHA || 'dev', relay: relayUrl(cfg) });
      }
      if (req.method === 'POST' && u.pathname === '/voice') {
        const p = await twilioForm(req, res, pq); if (!p) return;
        const from = p.From || '';
        const isBench = from === `client:${cfg.benchIdentity}`;
        const profile: Profile = isBench && isProfile(p.profile) ? p.profile : 'baseline';
        const mode = isBench && p.script === 'probe' ? 'probe' : 'public';
        const l = p.CallSid ? liveFor(p.CallSid) : null;
        l?.log.add('http-voice', { from, callStatus: p.CallStatus, direction: p.Direction, profile, mode });
        if (cfg.houseClosed) return send(res, 200, 'text/xml', sayHangupTwiml(CLOSED_LINE));
        return send(res, 200, 'text/xml', relayTwiml({ relayUrl: relayUrl(cfg), actionUrl: `${cfg.publicBaseUrl}/connect-action`,
          profile, params: { mode, profile } }));
      }
      if (req.method === 'POST' && (u.pathname === '/connect-action' || u.pathname === '/recording-status' || u.pathname === '/call-status')) {
        const p = await twilioForm(req, res, pq); if (!p) return;
        const k = u.pathname.slice(1);
        if (p.CallSid) liveFor(p.CallSid).log.add(k, { params: p });
        if (k === 'connect-action') return send(res, 200, 'text/xml', '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
        res.writeHead(204); return res.end();
      }
      if (u.pathname.startsWith('/admin/')) {
        if (!adminOk(req)) return json(res, 401, { error: 'unauthorized' });
        if (u.pathname === '/admin/sessions') {
          return json(res, 200, [...live.entries()].map(([sid, l]) => ({ callSid: sid, rows: l.log.rows.length, state: l.session?.state ?? null })));
        }
        if (u.pathname === '/admin/session') {
          const sid = u.searchParams.get('callSid') || '';
          const rows = live.get(sid)?.log.rows ?? readSessionFile(sessionsDir, sid);
          return rows ? json(res, 200, { callSid: sid, rows }) : json(res, 404, { error: 'not found' });
        }
        if (u.pathname === '/admin/house') return json(res, 200, houseLog.rows);
      }
      json(res, 404, { error: 'not found' });
    } catch (e) {
      json(res, 500, { error: 'internal' });
      console.error(e);
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, sock, head) => {
    const u = new URL(req.url || '/', 'http://internal');
    const pq = u.pathname + u.search;
    const sig = req.headers['x-twilio-signature'] as string | undefined;
    if (u.pathname !== '/relay' || !(cfg.insecureSkipSignature || validHandshake(cfg.authToken, sig, cfg.publicBaseUrl, pq))) {
      houseLog.add('handshake-rejected', { path: u.pathname, hasSignature: Boolean(sig) });
      console.log(JSON.stringify({ k: 'handshake-rejected', path: u.pathname, hasSignature: Boolean(sig) }));
      sock.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return sock.destroy();
    }
    wss.handleUpgrade(req, sock, head, ws => onSocket(ws));
  });

  function onSocket(ws: WebSocket) {
    let l: Live | null = null;
    const opened = stamp();
    ws.on('message', raw => {
      let m: Record<string, unknown>;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m.type === 'setup') {
        const callSid = String(m.callSid || '');
        if (!/^CA[0-9a-f]{32}$/.test(callSid)) return ws.close();
        l = liveFor(callSid);
        if (l.disposeTimer) { clearTimeout(l.disposeTimer); l.disposeTimer = null; }
        l.out.ws = ws;
        l.log.add('ws-open', { at: opened.t });
        l.log.add('in-setup', { msg: m });
        const reconnect = m.connectionType === 'reconnect';
        if (!l.session) {
          const params = (m.customParameters || {}) as Record<string, string>;
          const out: Outbound = { send: msg => { const w = l!.out.ws; if (w && w.readyState === w.OPEN) w.send(JSON.stringify(msg)); } };
          l.session = new RelaySession(params.mode === 'probe' ? probePlan() : PUBLIC_PLAN, out, l.log);
          l.session.begin();
        }
        if (!reconnect && !l.recordingSid) void record(callSid, l);
        return;
      }
      if (l?.session) l.session.onMessage(m);
    });
    ws.on('close', (code, reason) => {
      if (!l) return;
      const cur = l;
      cur.log.add('ws-close', { code, reason: reason.toString().slice(0, 200) });
      if (cur.out.ws === ws) cur.out.ws = null;
      // applicationReconnect: keep the session briefly in case Twilio reconnects the same call.
      cur.disposeTimer = setTimeout(() => { cur.session?.dispose(); live.delete(cur.log.callSid); }, 15000);
    });
  }

  async function record(callSid: string, l: Live) {
    l.recordingSid = 'pending';
    l.log.add('recording-requested');
    const user = cfg.apiKeySid || cfg.accountSid;
    const pass = cfg.apiKeySid ? cfg.apiKeySecret : cfg.authToken;
    const r = await deps.startRecording({ accountSid: cfg.accountSid, user, pass }, callSid, `${cfg.publicBaseUrl}/recording-status`);
    l.recordingSid = r.sid ?? null;
    l.log.add('recording-start', { ok: r.ok, sid: r.sid ?? null, attempts: scrub(r.attempts) });
  }

  return { server, live };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = loadConfig();
  const { server } = createServer(cfg);
  server.listen(cfg.port, () => console.log(JSON.stringify({ k: 'listening', port: cfg.port, relay: relayUrl(cfg) })));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
