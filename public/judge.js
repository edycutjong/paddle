// /judge, the page around the browser call. call.js owns the call (Voice SDK, /token, mic, keypad, hang-up, the live dial);
// this module only listens to what call.js reports (paddle:state / line / relay / key / gone) and arranges the page:
//   before the call: the rule, the call button and a replay of one recorded sale on its own dial;
//   during it:       a plain-language prompt, the timer, the lot pips, the line's own ConversationRelay messages;
//   after it:        the sheet of what happened on each lot, the relay message that priced each sale, and where to check it.
// Nothing here talks to Twilio or the server, and nothing a listener does can change the call or the price.
import { h, createDial, RULE_WHY } from '/static/lib.js';

const $ = id => document.getElementById(id);
const body = document.body;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

/* ───────────── the replay: lot 1 of recorded test call …08c3 (evidence/p6/filmed-call/session.json) ─────────────
   Each step is the line state the server's live bus produced from that call's log, re-timed from the moment the clock
   started (t = seconds). The caller is a scripted test voice; its onset on the recording came 0.75 s before
   ConversationRelay's interrupt report (evidence/p6/README.md). Nothing here is invented: these are the logged phrases. */
const LADDER = [500, 440, 380, 320, 260, 200];
const PHRASES = [[3, 'Now at five hundred, who will take it?', 500], [4, 'Now at four forty, who will take it?', 440],
  [5, 'Now at three eighty, who will take it?', 380], [6, 'Now at three twenty, who will take it?', 320]];
const CUT = { seq: 6, heard: 'Now at three twenty' };
const SOLD = { outcome: 'sold_caller', price: 320, tie: false, rule: 'A2', heard: 'Now at three twenty' };
const rl = (n, played, state, extra = {}) => ({ paddle: 823, state, lot: { lotNo: 1 }, ladder: LADDER, price: PHRASES[n - 1][2],
  tape: PHRASES.slice(0, n).map(([seq, text, price], i) => ({ seq, text, price, played: i < played })), cut: null, sold: null, ...extra });
const STEPS = [
  { t: 0, line: rl(1, 0, 'clock'), say: 'The price falls, one phrase at a time.' },
  { t: 2.019, line: rl(2, 1, 'clock') },
  { t: 4.320, line: rl(3, 2, 'clock') },
  { t: 6.059, line: rl(4, 3, 'clock') },
  { t: 6.202, mine: true, say: 'The caller shouts “Mine!” during “Now at three twenty”.' },
  { t: 6.951, line: rl(4, 3, 'frozen', { cut: CUT }), say: 'ConversationRelay reports the cut: “Now at three twenty” had played.' },
  { t: 7.255, line: rl(4, 3, 'sold', { cut: CUT, sold: SOLD }), say: 'Sold at 320, the last price heard in full.' },
];
const END = 7.255, HOLD = 4.8, LOOPS = 3;

function replay() {
  const stage = $('rstage'), btn = $('replaybtn'), said = $('rsaid');
  if (!stage || !btn || !said) return;
  // Build the dial off-page, then drop its clock and tape into the boxes the HTML already holds for them.
  const tmp = h('div');
  const dial = createDial(tmp, { svgClass: 'rdial', tapeClass: 'rtape', announce: false });
  $('rslot').replaceWith(tmp.querySelector('.rdial'));
  const tape = tmp.querySelector('.rtape'); tape.setAttribute('aria-label', 'Heard tape of the replayed lot');
  $('rtapeslot').replaceWith(tape);
  const mine = h('span', { class: 'rmine', 'aria-hidden': 'true', text: 'Mine!' });
  stage.append(mine, ...tmp.childNodes);
  let step = -1, t0 = 0, paused = true, raf = 0, loops = 0, at = 0, started = false;

  const show = i => {
    for (let k = step + 1; k <= i; k++) {
      const s = STEPS[k];
      if (s.line) dial.update({ line: s.line });
      if (s.say) said.textContent = s.say;
      if (s.mine) { mine.classList.remove('on'); void mine.offsetWidth; mine.classList.add('on'); }
    }
    step = i;
  };
  const reset = () => { step = -1; mine.classList.remove('on'); show(0); };
  const frame = now => {
    at = (now - t0) / 1000;
    let i = step; while (i + 1 < STEPS.length && STEPS[i + 1].t <= at) i++;
    if (i > step) show(i);
    if (at >= END + HOLD) {
      loops++;
      if (loops >= LOOPS) { stop('Replay'); return; }
      reset(); t0 = now; at = 0;
    }
    raf = requestAnimationFrame(frame);
  };
  const play = () => { if (!paused) return; if (step >= STEPS.length - 1 && at >= END) { reset(); at = 0; } paused = false; t0 = performance.now() - at * 1000; btn.textContent = 'Pause replay'; raf = requestAnimationFrame(frame); };
  function stop(label) { paused = true; cancelAnimationFrame(raf); btn.textContent = label; }
  btn.addEventListener('click', () => {
    if (paused) { if (btn.textContent === 'Replay') loops = 0; play(); } else stop('Play replay');
  });

  if (reduce.matches) { show(STEPS.length - 1); at = END; btn.textContent = 'Replay'; return { stop: () => {} }; }
  reset();
  // Start when the figure is on screen (it is, above the fold on a desktop); never runs while the call is on.
  const io = new IntersectionObserver(es => { if (!started && es.some(e => e.isIntersecting) && body.dataset.phase === 'idle') { started = true; play(); io.disconnect(); } }, { threshold: .35 });
  io.observe(stage);
  return { stop: () => { if (!paused) stop('Play replay'); } };
}
const rp = replay();

/* ───────────── the live call ───────────── */
const say = $('say'), sayBig = $('saybig'), saySub = $('saysub'), timerEl = $('timer'), paddleEl = $('paddleno'), lotsEl = $('lots');
const wireLog = $('wirelog'), keySent = $('keysent'), pad = $('keypad');
const SPOKEN_CAP_S = 225;   // src/session.ts capMs: 225000, the session cap; he closes the call at or before it

let phase = 'idle', lastLine = null, lastKey = '', started = 0, tick = 0, sawLine = false, errored = false;
const lots = new Map();     // lotNo -> { lotNo, title, outcome, price, tie, rule, heard, ev }
let bidEv = null;           // the last interrupt / dtmf frame on the current lot: the message that priced it

function setPhase(p) {
  if (phase === p) return;
  phase = p; body.dataset.phase = p;
  if (p !== 'idle') rp?.stop();
  if (p === 'call') requestAnimationFrame(() => say.focus({ preventScroll: true }));
  if (p === 'after') { renderSheet(); requestAnimationFrame(() => { $('sheeth').focus({ preventScroll: true }); scrollTo({ top: 0, behavior: reduce.matches ? 'auto' : 'smooth' }); }); }
  if (p === 'idle' && errored) requestAnimationFrame(() => {
    // the visible call button (the fixed bar on a phone), and the reason in view next to it
    const b = [$('callbtn'), $('mobilecall')].find(x => x && x.offsetParent !== null);
    b?.focus({ preventScroll: true });
    $('callerr').scrollIntoView({ block: 'center', behavior: reduce.matches ? 'auto' : 'smooth' });
  });
}

const spell = s => s.trim();
function prompt(big, sub, tone = '', stamp = false) {
  say.dataset.tone = tone;
  sayBig.replaceChildren(...big); if (stamp) sayBig.classList.add('stamp'); else sayBig.classList.remove('stamp');
  saySub.replaceChildren(...(Array.isArray(sub) ? sub : [sub]));
}
const em = t => h('em', { text: t });
const q = t => h('q', { text: spell(t) });

function promptFor(l) {
  if (!l) return prompt(['He’s on the line.'], 'He greets you, then puts lot 1 on the block. On a first call, lot 1 is a practice lot.');
  const lot = l.lot?.lotNo;
  switch (l.state) {
    case 'connected': return prompt(['He’s on the line.'], 'He greets you, then puts lot 1 on the block. On a first call, lot 1 is a practice lot.');
    case 'intro': return prompt([`Lot ${lot ?? ''} on the block.`], 'He describes it, then names a price and starts the clock.');
    case 'clock': return prompt(['Say ', em('Mine!')], 'or press any key. You pay the last price you fully heard.', 'go');
    case 'frozen': return prompt(['Clock stopped.'], 'He heard something and is listening. If it was a bid, the hammer comes next.');
    case 'sold': {
      const s = l.sold;
      if (!s) return;
      if (s.outcome === 'sold_caller' && s.tie) return prompt(['A tie: ', em(`yours at ${s.price}`)], s.heard ? ['You cut in partway through ', q(s.heard.trim() + '…'), ': the tie goes to you, at the price you cut into.'] : 'The tie goes to the bidder, at the lower price.', 'tie', true);
      if (s.outcome === 'sold_caller') return prompt(['Sold to you at ', em(String(s.price))], s.heard ? ['ConversationRelay reported ', q(s.heard), ' played in full: that is the price.'] : 'Priced by the clock in code, not by the language model.', 'sold', true);
      if (s.outcome === 'sold_room') return prompt([`The room took it at ${s.price}.`], 'No bid from the telephone, so a commission bid on the book takes it. The room bidders are characters he voices.', 'room');
      return prompt(['Lot closed.'], 'The call ended before the hammer.');
    }
    case 'ended': return prompt(['That’s the saleroom.'], 'He says goodbye and the line closes.');
  }
}

function pips() {
  const items = [];
  for (let n = 1; n <= 3; n++) {
    const r = lots.get(n);
    const v = r?.outcome === 'sold_caller' ? ` · yours ${r.price}` : r?.outcome === 'sold_room' ? ` · room ${r.price}` : '';
    const li = h('li', {}, `Lot ${n}`, v ? h('span', { class: 'pv', text: v }) : null);
    if (r?.outcome === 'sold_caller') li.className = 'you'; else if (r?.outcome === 'sold_room') li.className = 'room';
    else if (lastLine?.lot?.lotNo === n) { li.className = 'on'; li.setAttribute('aria-current', 'step'); }
    items.push(li);
  }
  lotsEl.replaceChildren(...items);
}

function onLine(l) {
  if (!l) return;
  sawLine = true; lastLine = l; body.dataset.line = l.state;
  if (l.state === 'sold' && l.sold) body.dataset.outcome = l.sold.outcome; else delete body.dataset.outcome;
  if (l.paddle) { paddleEl.hidden = false; paddleEl.textContent = `Paddle ${l.paddle}`; }
  const n = l.lot?.lotNo;
  if (n != null) {
    const r = lots.get(n) || { lotNo: n, title: l.lot.title, outcome: null };
    if (!lots.has(n)) bidEv = null;          // a new lot: the last bid frame belongs to the previous one
    r.title = l.lot.title || r.title; r.date = l.lot.date || r.date;
    if (l.state === 'sold' && l.sold && !r.outcome) Object.assign(r, { outcome: l.sold.outcome, price: l.sold.price, tie: l.sold.tie, rule: l.sold.rule, heard: l.sold.heard, ev: l.sold.outcome === 'sold_caller' ? bidEv : null });
    lots.set(n, r);
  }
  const key = l.state + ':' + (l.lot?.lotNo ?? '') + ':' + (l.sold?.outcome ?? '');
  if (key !== lastKey) { lastKey = key; promptFor(l); }
  pips();
}

const RELAY_SHOW = new Set(['setup', 'prompt', 'text', 'interrupt', 'dtmf', 'end']);
const TEXT_KINDS = new Set(['clock', 'hammer', 'room']);   // the bidding; the lot description and small talk stay off the wire
function wireRow(f) {
  let x = '';
  switch (f.type) {
    case 'text': { const t = (f.text || '').trim(); x = `“${t.length > 58 ? t.slice(0, 56).trimEnd() + '…' : t}”`; break; }
    case 'interrupt': x = `“${(f.utteranceUntilInterrupt || '').trim()}” · ${f.durationUntilInterruptMs} ms into the phrase`; break;
    case 'dtmf': x = `key ${f.digit}`; break;
    case 'prompt': x = `caller speech: ${f.words} word${f.words === 1 ? '' : 's'}${f.last ? ', final' : ''}`; break;
    case 'end': x = f.reason || ''; break;
    case 'setup': x = f.callStatus || ''; break;
  }
  const li = h('li', { class: `${f.dir} ${f.type} fresh` },
    h('span', { class: 'd', 'aria-label': f.dir === 'in' ? 'from ConversationRelay' : 'to ConversationRelay', text: f.dir === 'in' ? '←' : '→' }),
    h('span', { class: 't', text: f.type === 'text' ? f.kind : f.type }), h('span', { class: 'x', text: x }));
  return li;
}
function onRelay(f) {
  if (!f || !RELAY_SHOW.has(f.type) || (f.type === 'text' && !TEXT_KINDS.has(f.kind))) return;
  if (f.type === 'interrupt' || f.type === 'dtmf') bidEv = f;
  wireLog.querySelector('.empty')?.remove();
  wireLog.append(wireRow(f));
  while (wireLog.children.length > 6) wireLog.firstElementChild.remove();
}

function clock() {
  const s = Math.floor((Date.now() - started) / 1000);
  timerEl.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  timerEl.setAttribute('aria-label', `Call time ${Math.floor(s / 60)} minutes ${s % 60} seconds, of at most ${SPOKEN_CAP_S / 60 | 0} minutes ${SPOKEN_CAP_S % 60} seconds`);
}

function resetCall() {
  lots.clear(); bidEv = null; lastLine = null; lastKey = ''; sawLine = false; errored = false;
  wireLog.replaceChildren(h('li', { class: 'empty', text: 'The messages of your call appear here as they cross the WebSocket.' }));
  paddleEl.hidden = true; timerEl.hidden = true; delete body.dataset.line; delete body.dataset.outcome; pips();
}

document.addEventListener('paddle:state', e => {
  const { s } = e.detail;
  if (s === 'connecting') {
    if (phase !== 'call') { resetCall(); prompt(['Connecting…'], 'Allow the microphone if your browser asks. No cost to you.'); }
    setPhase('call');
  } else if (s === 'live') {
    started = Date.now(); timerEl.hidden = false; clock(); clearInterval(tick); tick = setInterval(clock, 1000);
    if (!sawLine) promptFor(null);
    setPhase('call');
  } else if (s === 'ended') {
    clearInterval(tick);
    errored = !$('callerr').hidden;
    if (!sawLine && errored) { setPhase('idle'); return; }
    setPhase('after');
  } else if (s === 'idle') {
    clearInterval(tick);
    errored = !$('callerr').hidden;
    if (phase === 'call') setPhase('idle');
  }
});
document.addEventListener('paddle:line', e => onLine(e.detail));
document.addEventListener('paddle:relay', e => onRelay(e.detail));
document.addEventListener('paddle:key', e => {
  const d = e.detail?.digit;
  const b = [...pad.querySelectorAll('button')].find(x => x.textContent === d);
  if (b) { b.classList.remove('sent'); void b.offsetWidth; b.classList.add('sent'); setTimeout(() => b.classList.remove('sent'), 260); }
  keySent.textContent = `Key ${d} sent. A key counts as a bid while the clock runs.`;
});

/* ───────────── after the call: the sheet ───────────── */
const HEARD_SRC = 'https://github.com/edycutjong/paddle/blob/main/src/heard.ts';
const PLAIN = {   // RULE_WHY (lib.js) in the caller's words; the code stays, linked to the resolver that applied it
  'A2': 'The last price you heard in full, as ConversationRelay reported it.',
  'A2+tie': 'You cut in partway through a price, so the tie went to you at the price you cut into.',
  'unaligned': 'Your cut-in did not line up with the clock, so the price before the latest phrase applied.',
  'no-interrupt': 'A bid with no cut-in report (a key, or a gap): the last price confirmed played, or timed to have finished.',
};
function renderSheet() {
  const rows = [...lots.values()].sort((a, b) => a.lotNo - b.lotNo);
  const won = rows.filter(r => r.outcome === 'sold_caller');
  const lede = $('sheetlede'), list = $('sheetrows'), h2 = $('sheeth');
  list.replaceChildren();
  if (!sawLine || !rows.length) {
    h2.textContent = 'The line closed';
    lede.replaceChildren('The saleroom answered and closed the line before a lot went on the block. When it is closed, when your paddle has had its calls for today, when all lines are busy or when today’s line budget is spent, the auctioneer says so in one sentence and hangs up. ',
      h('a', { href: '/', text: 'The board' }), ' and ', h('a', { href: '/evidence', text: 'the evidence' }), ' stay open.');
    return;
  }
  h2.textContent = won.length ? `You bought ${['', 'one lot', 'two lots', 'three lots'][won.length] || won.length + ' lots'}` : 'No lots for you this time';
  const paddle = lastLine?.paddle;
  lede.textContent = won.length
    ? `Every price below was decided in code from what ConversationRelay reported as played, not by the language model${paddle ? `. Your paddle is ${paddle}` : ''}.`
    : 'The room took what you did not bid on. Call again and shout “Mine!” while the price is falling.';
  for (const r of rows) {
    const you = r.outcome === 'sold_caller';
    const out = h('div', { class: 'out' }, r.price != null && r.outcome ? String(r.price) : '—',
      h('small', { text: you ? (r.tie ? 'yours · tie' : 'yours') : r.outcome === 'sold_room' ? 'the room' : 'not sold' }));
    const li = h('li', { class: you ? 'you' : '' }, h('div', { class: 'title' }, h('span', { class: 'lot', text: `${r.lotNo}.` }), ' ', r.title || 'Untitled lot',
      r.date ? h('span', { class: 'date', text: `, ${r.date}` }) : null), out);
    if (you) {
      const ev = r.ev;
      if (ev && ev.type === 'interrupt') li.append(h('div', { class: 'ev' }, h('b', { text: '← interrupt ' }), `utteranceUntilInterrupt “${(ev.utteranceUntilInterrupt || '').trim()}” · durationUntilInterruptMs ${ev.durationUntilInterruptMs}`));
      else if (ev && ev.type === 'dtmf') li.append(h('div', { class: 'ev' }, h('b', { text: '← dtmf ' }), `digit ${ev.digit}`));
      else if (r.heard) li.append(h('div', { class: 'ev' }, `heard “${r.heard.trim()}”`));
      const why = PLAIN[r.rule] || RULE_WHY[r.rule] || 'Priced by the clock in code';
      li.append(h('div', { class: 'rule2' }, `${why} `, r.rule ? h('a', { href: HEARD_SRC, text: `(rule ${r.rule})` }) : null));
    } else if (r.outcome === 'sold_room') li.append(h('div', { class: 'rule2', text: 'No bid from the telephone: the room took it at its reserve.' }));
    else li.append(h('div', { class: 'rule2', text: 'The call ended before the hammer on this lot.' }));
    list.append(li);
  }
  const why = $('checkboardwhy');
  if (why) why.textContent = won.length && paddle ? `lists today's hammers: yours are under paddle ${paddle}.` : "lists today's hammers and the paddle record.";
}

pips();
body.dataset.phase = 'idle';
