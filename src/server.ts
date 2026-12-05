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
import fs from 'node:fs';
import { RelaySession, probePlan, type Outbound } from './relay.ts';
import { Session } from './session.ts';
import { Store, callerHash, type Caller } from './store.ts';
import { loadPool, catalogueDay, dailyLots, roundPlan, demoLots, type DemoSeedLot, type RoundPlan } from './catalogue.ts';
import { LlmAuctioneer, providersFromEnv, type Auctioneer } from './llm.ts';
import { returningGreeting } from './twiml.ts';
import { priceWords, paddleWords } from './words.ts';

interface Live {
  log: SessionLog;
  session: RelaySession | Session | null;
  out: { ws: WebSocket | null };
  recordingSid: string | null;
  disposeTimer: NodeJS.Timeout | null;
}

export interface ServerDeps {
  startRecording: typeof startDualRecording;
  /** The auctioneer's model client; `bad` = a client whose keys are invalid (bench acceptance item 11). */
  llm?: (variant: 'live' | 'bad') => Auctioneer;
  store?: Store;
}

export function createServer(cfg: Config, deps: ServerDeps = { startRecording: startDualRecording }) {
  const sessionsDir = path.join(cfg.dataDir, 'sessions');
  const store = deps.store ?? new Store(path.join(cfg.dataDir, 'paddle.db'));
  const pool = loadPool(path.join(cfg.appDataDir, 'pool.json'));
  const demoSeed = JSON.parse(fs.readFileSync(path.join(cfg.appDataDir, 'demo-seed.json'), 'utf8')).lots as DemoSeedLot[];
  const llmFor = deps.llm ?? ((v: 'live' | 'bad') => new LlmAuctioneer(v === 'bad'
    ? providersFromEnv().map(p => ({ ...p, key: 'invalid-key-for-the-llm-down-test' })) : providersFromEnv()));
  const gavelFile = new URL('../public/audio/gavel.mp3', import.meta.url).pathname;
  let gavelMp3: Buffer | undefined;
  const live = new Map<string, Live>();
  const houseLog = new SessionLog(null, 'house', 500);
  const started = Date.now();

  function liveFor(callSid: string): Live {
    let l = live.get(callSid);
    if (!l) {
      l = { log: new SessionLog(sessionsDir, callSid), session: null, out: { ws: null }, recordingSid: null, disposeTimer: null };
      live.set(callSid, l);
    }
    return l;
  }
  /** Status callbacks (recording, call status, connect action) often arrive after the call's entry was disposed: log them
   *  to the call's file without re-creating a live entry that nothing would ever delete. */
  const logFor = (callSid: string): SessionLog => live.get(callSid)?.log ?? new SessionLog(sessionsDir, callSid);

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
        // A caller who hangs up before ConversationRelay connects never opens the socket: drop the entry after a minute.
        if (l && !l.session && !l.disposeTimer) l.disposeTimer = setTimeout(() => { if (!l.session) live.delete(l.log.callSid); }, 60000);
        l?.log.add('http-voice', { from, callStatus: p.CallStatus, direction: p.Direction, profile, mode });
        if (cfg.houseClosed) return send(res, 200, 'text/xml', sayHangupTwiml(CLOSED_LINE));
        // Paddle identity: HMAC of the caller (E.164 or client id). The raw number never reaches the database.
        const hash = callerHash(cfg.paddleSecret, from || 'anonymous:' + (p.CallSid || ''));
        const caller = store.touchCaller(hash, from.startsWith('client:') ? 'browser' : 'pstn', isBench ? 'bench' : null);
        if (p.CallSid) store.startCall(p.CallSid, caller.id, profile);
        l?.log.add('caller', { paddle: caller.paddleNo, calls: caller.calls, lotsWon: caller.lotsWon, returning: caller.returning });
        const greeting = caller.returning ? returningGreeting(paddleWords(caller.paddleNo), caller.lotsWon, priceWords) : undefined;
        const params: Record<string, string> = { mode, profile };
        if (isBench) for (const k of ['catalogue', 'teach', 'llm', 'cap']) if (p[k]) params[k] = String(p[k]).slice(0, 20);
        return send(res, 200, 'text/xml', relayTwiml({ relayUrl: relayUrl(cfg), actionUrl: `${cfg.publicBaseUrl}/connect-action`,
          profile, greeting, params }));
      }
      if (req.method === 'POST' && (u.pathname === '/connect-action' || u.pathname === '/recording-status' || u.pathname === '/call-status')) {
        const p = await twilioForm(req, res, pq); if (!p) return;
        const k = u.pathname.slice(1);
        if (p.CallSid) logFor(p.CallSid).add(k, { params: p });
        if (k === 'connect-action' && p.CallSid) {
          let reason = 'connect-action';
          try { reason = (JSON.parse(p.HandoffData || '{}') as { reason?: string }).reason || reason; } catch { /* not JSON */ }
          store.endCall(p.CallSid, p.SessionStatus === 'failed' ? `failed:${p.ErrorCode || ''}` : reason);
        }
        if (k === 'connect-action') return send(res, 200, 'text/xml', '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
        res.writeHead(204); return res.end();
      }
      if (req.method === 'GET' && u.pathname === '/audio/gavel.mp3') {
        res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'public, max-age=86400' });
        return res.end(gavelMp3 ??= fs.readFileSync(gavelFile));
      }
      if (u.pathname.startsWith('/admin/')) {
        if (adminOk(req) && u.pathname === '/admin/rounds') return json(res, 200, store.rounds(u.searchParams.get('callSid') || ''));
        if (!adminOk(req)) return json(res, 401, { error: 'unauthorized' });
        if (u.pathname === '/admin/sessions') {
          return json(res, 200, [...live.entries()].map(([sid, l]) => ({ callSid: sid, rows: l.log.rows.length, state: l.session?.state ?? null })));
        }
        if (u.pathname === '/admin/session') {
          const sid = u.searchParams.get('callSid') || '';
          const rows = live.get(sid)?.log.rows ?? readSessionFile(sessionsDir, sid);
          return rows ? json(res, 200, { callSid: sid, rows }) : json(res, 404, { error: 'not found' });
        }
        if (u.pathname === '/admin/house') return json(res, 200, { dropped: houseLog.dropped, rows: houseLog.rows });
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
    // Setup or a message that throws must not take the process, and every other live call on it, down.
    ws.on('message', raw => {
      try { onRaw(raw); } catch (e) {
        l?.log.add('session-error', { error: String((e as Error)?.stack || e).slice(0, 400) });
        console.error(JSON.stringify({ k: 'session-error', callSid: l?.log.callSid ?? null, error: String(e).slice(0, 200) }));
      }
    });
    function onRaw(raw: WebSocket.RawData) {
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
          const out: Outbound = { send: msg => { const w = l!.out.ws; if (!w || w.readyState !== w.OPEN) return false; w.send(JSON.stringify(msg)); return true; } };
          if (params.mode === 'probe') l.session = new RelaySession(probePlan(), out, l.log);
          else if (reconnect) {
            // A reconnect for a call this process no longer holds (machine restart): one line, then a clean close.
            l.log.add('reconnect-lost');
            out.send({ type: 'text', token: 'Line trouble on our side. The lot is withdrawn. Goodbye. ', last: true, interruptible: false });
            out.send({ type: 'end', handoffData: JSON.stringify({ reason: 'reconnect-lost' }) });
            store.endCall(callSid, 'reconnect-lost');
            return;
          } else l.session = publicSession(callSid, params, out, l.log);
          l.session.begin();
        } else if (reconnect) {
          l.log.add('reconnect-resumed', { state: l.session.state });
          if (l.session instanceof Session) l.session.resume();
        }
        if (!reconnect && !l.recordingSid) void record(callSid, l);
        return;
      }
      // Only the call's current socket drives it: a socket a reconnect replaced may still deliver a late message.
      if (!l?.session || l.out.ws !== ws) return;
      l.session.onMessage(m);
    }
    ws.on('error', e => {
      l?.log.add('ws-error', { error: String(e).slice(0, 200) });
      console.error(JSON.stringify({ k: 'ws-error', callSid: l?.log.callSid ?? null, error: String(e).slice(0, 200) }));
    });
    ws.on('close', (code, reason) => {
      if (!l) return;
      const cur = l;
      cur.log.add('ws-close', { code, reason: reason.toString().slice(0, 200), current: cur.out.ws === ws });
      // A socket that a reconnect already replaced closes late: the call lives on the new socket, so leave it alone
      // (disposing here would end the resumed call 15 s later).
      if (cur.out.ws !== ws) return;
      cur.out.ws = null;
      // applicationReconnect: hold the session (clock stopped) briefly in case Twilio reconnects the same call.
      if (cur.session instanceof Session) cur.session.suspend();
      cur.disposeTimer = setTimeout(() => { cur.session?.dispose(); live.delete(cur.log.callSid); }, 15000);
    });
  }

  function publicSession(callSid: string, params: Record<string, string>, out: Outbound, log: SessionLog): Session {
    const caller: Caller = store.callCaller(callSid) ?? { id: 0, paddleNo: 100, calls: 1, lotsWon: 0, cohort: null, returning: false };
    const day = catalogueDay();
    const bench = caller.cohort === 'bench';
    const hashAllowed = (store.db.prepare('SELECT caller_hash FROM callers WHERE id = ?').get(caller.id) as { caller_hash?: string } | undefined)?.caller_hash;
    const useDemo = (bench && params.catalogue === 'demo') || (hashAllowed ? cfg.demoCallers.includes(hashAllowed) : false);
    let rounds: RoundPlan[];
    if (useDemo) {
      const { lots, rooms } = demoLots(pool, demoSeed, day);
      rounds = lots.map((lot, i) => roundPlan(lot, callSid, false, rooms[i]));
    } else {
      const teachFirst = bench ? params.teach === '1' : caller.calls <= 1;
      rounds = dailyLots(pool, day).map((lot, i) => roundPlan(lot, callSid, teachFirst && i === 0));
    }
    // Bench only: a shorter call cap so the cap path can be checked on a real call without paying for 3:45.
    const cap = bench && params.cap ? Math.min(225, Math.max(30, Number(params.cap) || 225)) * 1000 : undefined;
    log.add('plan', { version: process.env.GIT_SHA || 'dev', day, demo: useDemo, paddle: caller.paddleNo, ...(cap ? { capMs: cap } : {}), rounds: rounds.map(r => ({ lotNo: r.lot.lotNo,
      id: r.lot.obj.id, ladder: r.ladder, room: r.roomPrice, teaching: r.teaching, est: [r.lot.estLow, r.lot.estHigh] })) });
    return new Session({ out, log, timing: cap ? { capMs: cap } : undefined, llm: llmFor(bench && params.llm === 'bad' ? 'bad' : 'live'), rounds, paddleNo: caller.paddleNo,
      lotsWonBefore: caller.lotsWon, gavelUrl: `${cfg.publicBaseUrl}/audio/gavel.mp3`,
      onRound: o => { if (!store.writeRound({ callSid, day: o.day, lotNo: o.lotNo, objectId: o.objectId, outcome: o.outcome,
        hammerPrice: o.hammerPrice, roomPrice: o.roomPrice, heardText: o.heardText, durationUntilInterruptMs: o.durationUntilInterruptMs,
        rule: o.rule, ambiguous: o.ambiguous, bidChannel: o.bidChannel, bidText: o.bidText, sentPrice: o.sentPrice, sentLog: o.sentLog,
        tRoundStart: o.tRoundStart, tInterrupt: o.tInterrupt, tBid: o.tBid, tSold: o.tSold, teaching: o.teaching })) {
        // The one-outcome-per-round backstop fired: never silent, the house log and the event table both say so.
        log.add('round-duplicate', { lotNo: o.lotNo, outcome: o.outcome, hammerPrice: o.hammerPrice });
        store.event(callSid, 'round-duplicate', { lotNo: o.lotNo, outcome: o.outcome });
        console.error(JSON.stringify({ k: 'round-duplicate', callSid, lotNo: o.lotNo }));
      } },
      onEvent: (kind, detail) => store.event(callSid, kind, detail),
      onEnd: (reason, sum) => store.endCall(callSid, reason, sum.lots),
    });
  }

  async function record(callSid: string, l: Live) {
    l.recordingSid = 'pending';
    l.log.add('recording-requested');
    const user = cfg.apiKeySid || cfg.accountSid;
    const pass = cfg.apiKeySid ? cfg.apiKeySecret : cfg.authToken;
    const r = await deps.startRecording({ accountSid: cfg.accountSid, user, pass }, callSid, `${cfg.publicBaseUrl}/recording-status`);
    l.recordingSid = r.sid ?? null;
    store.setRecording(callSid, l.recordingSid);
    l.log.add('recording-start', { ok: r.ok, sid: r.sid ?? null, attempts: scrub(r.attempts) });
  }

  return { server, live, store };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = loadConfig();
  const { server } = createServer(cfg);
  server.listen(cfg.port, () => console.log(JSON.stringify({ k: 'listening', port: cfg.port, relay: relayUrl(cfg) })));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
