// The browser call button: Twilio Voice JS SDK, a capped /token, the caller's OWN dial and tape (SSE filtered to their
// session), a keypad (any key = bid) and plain-language errors. Loaded by /judge and /call.
import { h, createDial, renderCard, openEvents } from '/static/lib.js';

const BUCKET = document.body.dataset.bucket === 'judge' ? 'judge' : 'public';
const watchLine = new URLSearchParams(location.search).get('line'); // /call?line=<paddle>: watch a line, no call button
const $ = id => document.getElementById(id);

const dial = createDial($('dialwrap'));
const card = $('card');
let line = null;
const redraw = () => { dial.update({ line }); card.hidden = !line?.lot; renderCard(card, line?.lot ?? null, line && line.state === 'sold' ? line.sold : null); };
redraw();

function browserId() {
  let id = localStorage.getItem('paddle.browserId');
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) { id = crypto.randomUUID(); localStorage.setItem('paddle.browserId', id); }
  return id;
}

const stateEl = $('callstate'), errEl = $('callerr'), btn = $('callbtn'), hang = $('hangup'), pad = $('keypad'), mbtn = $('mobilecall');
function setState(s, text) { stateEl.dataset.s = s; stateEl.textContent = text; }
function showErr(msg) { errEl.hidden = !msg; errEl.textContent = msg || ''; }
function busy(v) { for (const b of [btn, mbtn]) if (b) b.disabled = v; }

let events = null, device = null, call = null;
function follow(q) {
  if (events) events.close();
  events = openEvents('/events?' + q, { line: l => { line = l; redraw(); }, gone: () => { redraw(); } });
}

if (watchLine && /^\d{3}$/.test(watchLine)) {
  follow('line=' + watchLine);
  $('callui')?.setAttribute('hidden', '');
  $('watchnote')?.removeAttribute('hidden');
}

async function micCheck() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('nomedia'), { kind: 'nomedia' });
  try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach(t => t.stop()); }
  catch (e) { throw Object.assign(new Error(e.name), { kind: e.name === 'NotAllowedError' || e.name === 'SecurityError' ? 'denied' : e.name === 'NotFoundError' ? 'nomic' : 'mic' }); }
}

async function getToken() {
  let r;
  try { r = await fetch(`/token?id=${encodeURIComponent(browserId())}&bucket=${BUCKET}`, { cache: 'no-store' }); }
  catch { throw Object.assign(new Error('net'), { kind: 'net' }); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 429) throw Object.assign(new Error(j.message), { kind: 'cap', msg: j.message });
  if (!r.ok) throw Object.assign(new Error(j.message || 'token'), { kind: 'server', msg: j.message });
  return j;
}

const ERR = {
  denied: 'The microphone is blocked. Allow the microphone for this site (the lock icon in the address bar), then press Call again.',
  nomic: 'No microphone was found. Plug one in or use the phone number instead.',
  nomedia: 'This browser cannot open a microphone here. Use the phone number instead.',
  mic: 'The microphone could not be opened. Close other apps that use it, then press Call again.',
  net: 'Network trouble: could not reach the saleroom. Check your connection and press Call again.',
  cap: 'The saleroom is full. Try again in a few minutes, or dial the number.',
  server: 'The saleroom is not taking browser calls right now. Dial the number instead.',
};

function cleanup() {
  hang.hidden = true; pad.hidden = true; btn.hidden = false; if (mbtn) mbtn.hidden = false; busy(false);
  btn.textContent = call ? 'Call again' : btn.textContent; if (mbtn) mbtn.textContent = btn.textContent;
  try { device && device.destroy(); } catch { /* gone */ }
  device = null; call = null;
}

async function start() {
  showErr(''); busy(true); setState('connecting', 'Connecting…');
  try {
    await micCheck();
    const t = await getToken();
    follow('me=' + t.identity);
    if (!window.Twilio || !window.Twilio.Device) throw Object.assign(new Error('sdk'), { kind: 'server' });
    device = new window.Twilio.Device(t.token, { logLevel: 'error', codecPreferences: ['opus', 'pcmu'], closeProtection: true });
    device.on('error', e => { showErr(ERR.server + ` (${e.code || e.message})`); setState('ended', 'Call ended'); cleanup(); });
    device.on('tokenWillExpire', async () => { try { device.updateToken((await getToken()).token); } catch { /* the call carries on until it ends */ } });
    call = await device.connect({ params: {} });
    btn.hidden = true; if (mbtn) mbtn.hidden = true; hang.hidden = false; pad.hidden = false;
    call.on('ringing', () => setState('connecting', 'Ringing…'));
    call.on('accept', () => setState('live', 'In the saleroom'));
    call.on('disconnect', () => { setState('ended', 'Call ended'); cleanup(); });
    call.on('cancel', () => { setState('ended', 'Call ended'); cleanup(); });
    call.on('error', e => { showErr(`The call hit an error (${e.code || e.message}). Press Call again.`); setState('ended', 'Call ended'); cleanup(); });
  } catch (e) {
    showErr(e.msg || ERR[e.kind] || ERR.net); setState('idle', 'Ready'); busy(false); cleanup();
  }
}

for (const b of [btn, mbtn]) b && b.addEventListener('click', start);
hang.addEventListener('click', () => { try { call && call.disconnect(); } catch { /* gone */ } });
for (const k of '123456789*0#') {
  pad.append(h('button', { type: 'button', 'aria-label': `Key ${k}`, text: k }));
}
pad.addEventListener('click', e => { const b = e.target.closest('button'); if (b && call) call.sendDigits(b.textContent); });
document.addEventListener('keydown', e => {
  if (!call || e.metaKey || e.ctrlKey || e.altKey) return;
  if (/^[0-9*#]$/.test(e.key) && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) call.sendDigits(e.key);
});

fetch('/api/config').then(r => r.json()).then(c => {
  if (!c.browserCall) { btn.disabled = true; if (mbtn) mbtn.disabled = true; showErr('Browser calling is not set up on this server. Dial the number instead.'); }
  if (!c.open) showErr('The saleroom is closed right now. The board and the evidence stay open.');
  const t = $('phone'); if (t && c.phone) { t.href = 'tel:' + c.phone; t.textContent = fmt(c.phone); }
}).catch(() => {});
function fmt(e) { const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e || ''); return m ? `+1 (${m[1]}) ${m[2]}-${m[3]}` : e; }
setState('idle', 'Ready');
