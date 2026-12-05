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
import type { LotView } from './bus.ts';
import { loadPool, catalogueDay, dailyLots, roundPlan, demoLots, type DemoSeedLot, type RoundPlan, type PoolObject } from './catalogue.ts';
import { LlmAuctioneer, providersFromEnv, type Auctioneer } from './llm.ts';
import { returningGreeting } from './twiml.ts';
import { priceWords, paddleWords } from './words.ts';
import twilio from 'twilio';
import { LiveBus, type LineMeta } from './bus.ts';
import { Guard, DEFAULT_GUARD, fetchBalance, type Bucket } from './abuse.ts';
import { gameValues } from './catalogue.ts';
import { servePublic, SECURITY_HEADERS, serveNotFound } from './pages.ts';

interface Live {
  log: SessionLog;
  session: RelaySession | Session | null;
  out: { ws: WebSocket | null };
  recordingSid: string | null;
  disposeTimer: NodeJS.Timeout | null;
  /** Who is on this line (set at /voice): a browser identity, never a phone number. */
  meta: { identity: string | null; bench: boolean; channel: 'pstn' | 'browser'; bucket: Bucket; startedAt: number };
}

export interface ServerDeps {
  startRecording: typeof startDualRecording;
  /** The auctioneer's model client; `bad` = a client whose keys are invalid (bench acceptance item 11). */
  llm?: (variant: 'live' | 'bad') => Auctioneer;
  store?: Store;
  /** The Twilio balance reader (USD); tests inject a stub so nothing touches the network. */
  balance?: () => Promise<number | null>;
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
  const bus = new LiveBus(pool);
  const guard = new Guard(store, { ...DEFAULT_GUARD, ...cfg.guard }, { killedByEnv: cfg.houseClosed });
  /** Browser identities that asked for the judge bucket (via /judge's /token); unspoofable from a Voice SDK param. */
  const judgeIdentities = new Map<string, number>();
  const imgDir = path.join(cfg.dataDir, 'img');
  const evidenceDir = new URL('../evidence/', import.meta.url).pathname;
  const clientIp = (req: http.IncomingMessage) => String(req.headers['fly-client-ip'] || req.socket.remoteAddress || 'unknown');
  const browserIdentity = (uuid: string) => 'b' + callerHash(cfg.paddleSecret, 'browser:' + uuid.toLowerCase()).slice(0, 24);
  const exemptHash = (h: string) => cfg.demoCallers.includes(h);

  function liveFor(callSid: string): Live {
    let l = live.get(callSid);
    if (!l) {
      l = { log: new SessionLog(sessionsDir, callSid), session: null, out: { ws: null }, recordingSid: null, disposeTimer: null,
        meta: { identity: null, bench: false, channel: 'pstn', bucket: 'public', startedAt: Date.now() } };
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
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...SECURITY_HEADERS });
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

  const lotView = (o: PoolObject, lotNo: number, lo: number | null, hi: number | null): LotView => ({
    lotNo, title: o.title, maker: o.maker, date: o.date, medium: o.medium, credit: o.credit, img: `/img/${o.id}.jpg`, url: o.url, estLow: lo, estHigh: hi });
  const estFor = (id: number): { lo: number; hi: number } => {
    const d = demoSeed.find(x => x.id === id);
    const g = gameValues(id);
    return { lo: d?.estLow ?? g.estLow, hi: d?.estHigh ?? g.estHigh };
  };
  const poolById = new Map(pool.map(o => [o.id, o]));
  /** The frozen dial of a past hammer: the clock phrases that were sent, which ConversationRelay reported played, and the cut. */
  function frozen(h: { sentLog: string; ladder: string | null; heard: string | null; price: number | null; objectId: number }) {
    let sent: { seq: number; price: number | null; text: string; kind: string; played?: boolean }[] = [];
    try { sent = JSON.parse(h.sentLog); } catch { /* old row */ }
    const clock = sent.filter(x => x.kind === 'clock' && typeof x.price === 'number');
    const tape = clock.slice(-6).map(x => ({ seq: x.seq, text: String(x.text).trim(), price: x.price, played: Boolean(x.played) }));
    const g = gameValues(h.objectId);
    const prices = clock.map(x => x.price as number).concat(h.price !== null ? [h.price] : []);
    const top = Math.max(g.start, ...prices), floor = Math.min(g.floor, ...prices);
    const open = [...tape].reverse().find(x => !x.played);
    let exact: number[] | null = null;
    try { const l = h.ladder ? JSON.parse(h.ladder) : null; if (Array.isArray(l) && l.length >= 2) exact = l; } catch { /* old row */ }
    // Rows written before the ladder was stored fall back to the two ends of the game-value ladder (the dial's dark-arc count is then not claimed).
    return { ladder: exact ?? [top, floor], exactLadder: exact !== null, tape, cut: open && h.heard ? { seq: open.seq, heard: h.heard.trim() } : null };
  }
  function hammerViews(day: string, limit = 50) {
    return store.hammers(day, limit).map(h => {
      const o = poolById.get(h.objectId); const e = estFor(h.objectId);
      return { at: h.at, paddle: h.paddle, lotNo: h.lotNo, title: o?.title ?? 'Lot', price: h.price, outcome: h.outcome, heard: h.heard, tie: h.tie, rule: h.rule,
        lot: o ? lotView(o, h.lotNo, e.lo, e.hi) : null, ...frozen(h) };
    });
  }
  /** Best bargain today: caller sales ranked by how far under the (game-value) estimate the hammer fell. */
  function bargainViews(day: string) {
    return store.hammers(day, 200).filter(h => h.outcome === 'sold_caller' && h.price !== null).map(h => {
      const o = poolById.get(h.objectId); const e = estFor(h.objectId);
      return { paddle: h.paddle, lotNo: h.lotNo, title: o?.title ?? 'Lot', price: h.price as number, under: e.lo - (h.price as number) };
    }).filter(b => b.under > 0).sort((a, b) => b.under - a.under).slice(0, 5);
  }
  let evidenceCache: unknown = null;
  function evidenceSummary() {
    if (evidenceCache) return evidenceCache;
    const rd = (f: string) => { try { return JSON.parse(fs.readFileSync(evidenceDir + f, 'utf8')); } catch { return null; } };
    return (evidenceCache = { all: rd('summary.json'), finalMatcher: rd('summary-final-matcher.json') });
  }
  let rowsCache: Record<string, string>[] | null = null;
  /** The committed per-sale rows behind the accuracy numbers (evidence/p1b/report-sales.csv), for the /evidence rule toggle. */
  function evidenceRows(): Record<string, string>[] {
    if (rowsCache) return rowsCache;
    let text = '';
    try { text = fs.readFileSync(evidenceDir + 'p1b/report-sales.csv', 'utf8'); } catch { return (rowsCache = []); }
    const recs: string[][] = []; let cur: string[] = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
      else if (c === '"') q = true;
      else if (c === ',') { cur.push(field); field = ''; }
      else if (c === '\n') { cur.push(field); recs.push(cur); cur = []; field = ''; }
      else if (c !== '\r') field += c;
    }
    if (field || cur.length) { cur.push(field); recs.push(cur); }
    const [hdr, ...body] = recs;
    const keep = ['call', 'name', 'release', 'outcome', 'rule', 'ambiguous', 'exact', 'correct', 'tie_flag_on_exact', 'tie_ok', 'error_steps', 'hammer', 'truth', 'sent_price', 'heard_text'];
    return (rowsCache = body.filter(r => r.length === hdr!.length).map(r => Object.fromEntries(keep.map(k => [k, r[hdr!.indexOf(k)] ?? '']))));
  }
  async function serveImage(res: http.ServerResponse, id: number) {
    const o = poolById.get(id);
    if (!o) return json(res, 404, { error: 'not found' });
    const file = path.join(imgDir, `${id}.jpg`);
    try {
      if (!fs.existsSync(file)) {
        const r = await fetch(o.image, { signal: AbortSignal.timeout(10000) });
        const buf = Buffer.from(await r.arrayBuffer());
        if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/') || buf.length > 3_000_000) return json(res, 502, { error: 'image unavailable' });
        fs.mkdirSync(imgDir, { recursive: true });
        fs.writeFileSync(file, buf);
      }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400', ...SECURITY_HEADERS });
      res.end(fs.readFileSync(file));
    } catch { json(res, 502, { error: 'image unavailable' }); }
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://internal');
    const pq = u.pathname + u.search;
    try {
      if (req.method === 'GET' && u.pathname === '/healthz') {
        return json(res, 200, { ok: true, uptimeS: Math.round((Date.now() - started) / 1000), liveCalls: live.size,
          version: process.env.GIT_SHA || 'dev', relay: relayUrl(cfg), open: guard.closed() === null });
      }
      if (req.method === 'GET' && u.pathname === '/api/config') {
        return json(res, 200, { phone: cfg.publicPhone, open: guard.closed() === null, judging: guard.judging(), browserCall: Boolean(cfg.twimlAppSid && cfg.apiKeySid) });
      }
      if (req.method === 'GET' && u.pathname === '/token') {
        const ip = clientIp(req);
        const uuid = u.searchParams.get('id') || '';
        if (!/^[0-9a-fA-F-]{36}$/.test(uuid)) return json(res, 400, { error: 'bad-id', message: 'Reload the page and try again.' });
        if (!cfg.twimlAppSid || !cfg.apiKeySid) return json(res, 503, { error: 'not-configured', message: 'Browser calling is not set up on this server. Dial the number instead.' });
        const closed = guard.closed();
        if (closed) return json(res, 503, { error: 'closed', message: 'The saleroom is closed right now. The board and the evidence stay open.' });
        const identity = browserIdentity(uuid);
        if (identity === cfg.benchIdentity) return json(res, 400, { error: 'bad-id' }); // structurally impossible; checked anyway
        const lim = guard.token(ip, exemptHash(callerHash(cfg.paddleSecret, `client:${identity}`)));
        if (!lim.ok) {
          houseLog.add('guard', { reason: 'token-' + lim.why });
          res.setHeader('retry-after', String(lim.retryAfterS));
          return json(res, 429, { error: 'token-cap', retryAfterS: lim.retryAfterS,
            message: lim.why === 'day' ? "The saleroom's browser-call allowance for the last 24 hours is used up. Try again later, or dial the number."
              : 'Too many browser calls from this connection right now. Try again later, or dial the number.' });
        }
        const bucket: Bucket = u.searchParams.get('bucket') === 'judge' ? 'judge' : 'public';
        const now = Date.now();
        if (bucket === 'judge') judgeIdentities.set(identity, now + 10 * 60_000); else judgeIdentities.delete(identity);
        if (judgeIdentities.size > 2000) for (const [k, v] of judgeIdentities) if (v < now) judgeIdentities.delete(k);
        const tok = new twilio.jwt.AccessToken(cfg.accountSid, cfg.apiKeySid, cfg.apiKeySecret, { identity, ttl: 300 });
        tok.addGrant(new twilio.jwt.AccessToken.VoiceGrant({ outgoingApplicationSid: cfg.twimlAppSid, incomingAllow: false }));
        return json(res, 200, { token: tok.toJwt(), identity, ttl: 300, bucket });
      }
      if (req.method === 'GET' && u.pathname === '/events') {
        const me = u.searchParams.get('me') || '';
        const line = u.searchParams.get('line');
        if (me && !/^b[0-9a-f]{24}$/.test(me)) return json(res, 400, { error: 'bad-me' });
        if (line && !/^\d{3}$/.test(line)) return json(res, 400, { error: 'bad-line' });
        const ok = bus.subscribe(req, res, { me: me || undefined, line: line ? Number(line) : undefined, relay: u.searchParams.get('relay') === '1' });
        if (!ok) return json(res, 503, { error: 'busy' });
        return;
      }
      if (req.method === 'GET' && u.pathname === '/api/today') {
        const day = catalogueDay();
        const lots = dailyLots(pool, day).map(l => lotView(l.obj, l.lotNo, l.estLow, l.estHigh));
        const hammers = hammerViews(day);
        const lastDay = hammers.length ? null : store.lastHammerDay();
        const last = lastDay && lastDay !== day ? hammerViews(lastDay, 1)[0] ?? null : null;
        return json(res, 200, { day, lots, hammers, bargains: bargainViews(day), lastDay: last ? lastDay : null, last,
          open: guard.closed() === null, phone: cfg.publicPhone });
      }
      if (req.method === 'GET' && u.pathname === '/api/hammers') {
        const day = u.searchParams.get('day') || catalogueDay();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json(res, 400, { error: 'bad-day' });
        return json(res, 200, { day, hammers: hammerViews(day), bargains: bargainViews(day) });
      }
      if (req.method === 'GET' && u.pathname === '/api/evidence/summary') {
        return json(res, 200, evidenceSummary());
      }
      if (req.method === 'GET' && u.pathname === '/api/evidence/rows') return json(res, 200, evidenceRows());
      if (req.method === 'GET' && /^\/img\/\d+\.jpg$/.test(u.pathname)) return serveImage(res, Number(u.pathname.slice(5, -4)));
      // HEAD is answered like GET (link checkers and card scrapers use it); node drops the body for HEAD.
      if ((req.method === 'GET' || req.method === 'HEAD') && servePublic(res, u.pathname, cfg.publicPhone)) return;
      if (req.method === 'POST' && u.pathname === '/voice') {
        const p = await twilioForm(req, res, pq); if (!p) return;
        const from = p.From || '';
        const isBench = from === `client:${cfg.benchIdentity}`;
        const profile: Profile = isBench && isProfile(p.profile) ? p.profile : 'baseline';
        const mode = isBench && p.script === 'probe' ? 'probe' : 'public';
        const l = p.CallSid ? liveFor(p.CallSid) : null;
        // A caller who hangs up before ConversationRelay connects never opens the socket: drop the entry after a minute.
        if (l && !l.session && !l.disposeTimer) l.disposeTimer = setTimeout(() => { if (!l.session) { live.delete(l.log.callSid); bus.close(l.log.callSid); } }, 60000);
        l?.log.add('http-voice', { from, callStatus: p.CallStatus, direction: p.Direction, profile, mode });
        // Paddle identity: HMAC of the caller (E.164 or client id). The raw number never reaches the database.
        const hash = callerHash(cfg.paddleSecret, from || 'anonymous:' + (p.CallSid || ''));
        const identity = from.startsWith('client:') ? from.slice('client:'.length) : null;
        const exempt = isBench || exemptHash(hash);
        const judgeUntil = identity ? judgeIdentities.get(identity) : undefined;
        // The judge bucket: /judge's token (browser) or, during the judging window, the number itself.
        const bucket: Bucket = (judgeUntil && judgeUntil > Date.now()) || (guard.judging() && !identity) ? 'judge' : 'public';
        const verdict = guard.admit({ hash, callSid: p.CallSid || null, exempt, bucket });
        if (!verdict.ok) {
          houseLog.add('guard', { reason: verdict.reason, ...verdict.detail });
          store.event(p.CallSid || null, 'guard', { reason: verdict.reason, ...verdict.detail });
          console.log(JSON.stringify({ k: 'guard', reason: verdict.reason, ...verdict.detail }));
          if (l) { if (l.disposeTimer) clearTimeout(l.disposeTimer); live.delete(l.log.callSid); }
          return send(res, 200, 'text/xml', sayHangupTwiml(verdict.line));
        }
        const caller = store.touchCaller(hash, identity ? 'browser' : 'pstn', isBench ? 'bench' : null);
        if (exempt && !isBench) store.setCohort(caller.id, 'exempt');
        if (p.CallSid) store.startCall(p.CallSid, caller.id, profile, bucket);
        if (l) l.meta = { identity, bench: isBench, channel: identity ? 'browser' : 'pstn', bucket, startedAt: Date.now() };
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
        if (u.pathname === '/admin/guard') return json(res, 200, guard.status());
        if (u.pathname === '/admin/close') { guard.setKilled(u.searchParams.get('on') !== '0'); return json(res, 200, guard.status()); }
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && /text\/html/.test(String(req.headers.accept || '')) && serveNotFound(res)) return;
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
    let winStart = Date.now(), winN = 0;
    ws.on('message', raw => {
      // Cost breaker on the socket: a runaway peer (more than 40 messages/s sustained) is cut off, not served.
      const now = Date.now();
      if (now - winStart > 10_000) { winStart = now; winN = 0; }
      if (++winN > 400) { l?.log.add('guard-ws-flood'); console.error(JSON.stringify({ k: 'guard-ws-flood', callSid: l?.log.callSid ?? null })); return ws.close(1008, 'rate'); }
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
        if (!l.log.onRow) {
          const sid = callSid, who = store.callCaller(callSid);
          bus.open(sid, { paddle: who?.paddleNo ?? 0, identity: l.meta.identity, bench: l.meta.bench, channel: l.meta.channel });
          l.log.onRow = row => bus.row(sid, row);
        }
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
      cur.disposeTimer = setTimeout(() => { cur.session?.dispose(); live.delete(cur.log.callSid); bus.close(cur.log.callSid); }, 15000);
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
        tRoundStart: o.tRoundStart, tInterrupt: o.tInterrupt, tBid: o.tBid, tSold: o.tSold, teaching: o.teaching,
        ladder: rounds.find(r => r.lot.lotNo === o.lotNo)?.ladder })) {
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

  /** The hard-cap breaker: any call older than the guard's ceiling is ended, whatever the session thinks it is doing. */
  function sweep(nowMs = Date.now()) {
    for (const [sid, l] of live) {
      if (!l.session || nowMs - l.meta.startedAt <= guard.cfg.callHardCapMs) continue;
      l.log.add('cost-breaker', { ageMs: nowMs - l.meta.startedAt });
      store.endCall(sid, 'cost-breaker');
      try { l.session.dispose(); } catch { /* already gone */ }
      try { l.out.ws?.close(1008, 'cap'); } catch { /* already gone */ }
      live.delete(sid); bus.close(sid);
    }
  }

  /** Background guard work: the Twilio balance floor (every 10 min) and the per-call hard-cap sweep (every 15 s). */
  function startWatchers() {
    const readBalance = deps.balance ?? (() => fetchBalance(cfg.accountSid, cfg.apiKeySid || cfg.accountSid, cfg.apiKeySid ? cfg.apiKeySecret : cfg.authToken));
    const checkBalance = async () => {
      const b = await readBalance();
      if (b === null) { houseLog.add('balance-unreadable'); return; }
      const was = guard.closed();
      guard.setBalance(b);
      if (guard.closed() === 'balance' && was !== 'balance') {
        houseLog.add('guard', { reason: 'balance-floor', balance: b, floor: guard.cfg.balanceFloorUsd });
        console.error(JSON.stringify({ k: 'guard', reason: 'balance-floor', balance: b }));
      }
    };
    void checkBalance();
    const t1 = setInterval(() => void checkBalance(), 10 * 60_000);
    const t2 = setInterval(sweep, 15_000);
    t1.unref(); t2.unref();
    return () => { clearInterval(t1); clearInterval(t2); };
  }

  return { server, live, store, bus, guard, startWatchers, sweep };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = loadConfig();
  const { server, startWatchers, bus } = createServer(cfg);
  startWatchers();
  server.listen(cfg.port, () => console.log(JSON.stringify({ k: 'listening', port: cfg.port, relay: relayUrl(cfg) })));
  const stop = () => { bus.closeAll(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
