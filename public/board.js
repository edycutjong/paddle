import { h, createDial, renderCard, openEvents, fmtEt, fmtPhone } from '/static/lib.js';

const dial = createDial(document.getElementById('dialwrap'));
const card = document.getElementById('card');
const soldAt = new Map();          // line id -> when this viewer first saw the hammer (the call ends a little later)
const lines = new Map();           // id -> LineState (live)
let today = null, frozen = null;   // frozen = the last sold line, kept on screen after the call ends
const dayParam = new URLSearchParams(location.search).get('day');

function pick() {
  const arr = [...lines.values()].sort((a, b) => b.at - a.at);
  return { line: arr[0] || null, count: arr.length, index: arr.length ? 1 : 0 };
}

/** A past hammer shaped like a LineState, so the idle dial is the real stopped clock, not a sentence. */
function frozenLine(src) {
  if (!src) return null;
  if (src.idle) return src;                          // a live line we kept when its call ended (already a LineState)
  if (src.ladder) return { id: 'idle', idle: true, at: src.at, paddle: src.paddle, state: 'sold', lot: src.lot, price: src.price, ladder: src.ladder, exactLadder: src.exactLadder, tape: src.tape || [], cut: src.cut || null,
    sold: { outcome: src.outcome, price: src.price, tie: src.tie, rule: src.rule || null, heard: src.heard } };
  return src;
}

function render() {
  const { line, count } = pick();
  // A kept line only stands in until a newer hammer exists on the server's list.
  const newest = today && today.hammers[0];
  if (frozen && newest && Date.parse(newest.at) > frozen.keptAt) frozen = null;
  const idleSrc = !line ? (frozen || (today && (newest || today.last))) : null;
  const shown = line || frozenLine(idleSrc);
  dial.update({ line: shown, lineCount: count, lineIndex: 1 });
  renderCard(card, shown?.lot ?? null, shown && shown.state === 'sold' ? shown.sold : null);
  document.getElementById('housestate').textContent = line ? '— a call is on the line' : '— line open';
}

function row(hm) {
  const li = h('li', {},
    h('span', { class: 'd', text: fmtEt(hm.at) }),
    h('span', { class: 'd', text: hm.paddle ? `paddle ${hm.paddle}` : 'the room' }),
    h('span', {}, `${hm.lotNo} · ${hm.title}`),
    h('span', { class: 'd', text: String(hm.price) }));
  if (hm.heard || hm.rule === 'A2+tie') li.append(h('span', { class: 'heard' }, hm.heard ? `ConversationRelay played: “${hm.heard.trim()}”` : 'no cut-in',
    hm.rule === 'A2+tie' ? h('span', { class: 'tie', text: 'tie → bidder' }) : null));
  return li;
}

function renderLists() {
  const hs = document.getElementById('hammers'); hs.replaceChildren();
  const bs = document.getElementById('bargains'); bs.replaceChildren();
  if (!today) return;
  document.getElementById('dayline').textContent = `Catalogue day ${today.day} · 3 lots · the catalogue changes at 9 a.m. ET`;
  hs.append(h('li', { class: 'head' }, h('span', { text: 'Time ET' }), h('span', { text: 'Paddle' }), h('span', { text: 'Lot' }), h('span', { text: 'Hammer' })));
  if (!today.hammers.length) {
    hs.append(h('li', { class: 'note' }, h('span', { class: 'empty-note', text: 'No hammer yet today. Be the first.' })));
    if (today.lastDay) hs.append(h('li', { class: 'note' }, h('a', { href: `/?day=${today.lastDay}`, class: 'tap', text: `See the last real results (${today.lastDay})` })));
  } else for (const hm of today.hammers) hs.append(row(hm));
  if (!today.bargains.length) bs.append(h('li', { class: 'note' }, h('span', { class: 'empty-note', text: 'No bargain yet. A bargain is a hammer under the estimate.' })));
  else for (const b of today.bargains) bs.append(h('li', {}, h('span', { class: 'd', text: `paddle ${b.paddle}` }), h('span', {}, `${b.lotNo} · ${b.title}`), h('span', { class: 'd', text: `${b.under} under estimate` })));
}

async function loadToday() {
  try {
    const r = await fetch(dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam) ? `/api/hammers?day=${dayParam}` : '/api/today');
    const j = await r.json();
    today = dayParam ? { day: j.day, hammers: j.hammers, bargains: j.bargains, lastDay: null, last: null, phone: '' } : j;
    renderLists(); render(); strip();
  } catch { /* offline: the board keeps its last state */ }
}

let evidence = null;
async function strip() {
  const el = document.getElementById('strip');
  try { evidence = evidence || await (await fetch('/api/evidence/summary')).json(); } catch { return; }
  const a = evidence.all, f = evidence.finalMatcher;
  el.replaceChildren();
  if (a) {
    const stat = (n, l, href) => h('a', { class: 'stat tap', href }, h('div', { class: 'n', text: n }), h('div', { class: 'l', text: l }));
    el.append(
      stat(`${a.heard_correct_k}/${a.heard_correct_n}`, `heard price correct vs the audio, all ${a.calls} test calls (${a.heard_exact_k} exact + ${a.tie_to_bidder_k} tie)`, '/evidence#heard'),
      stat(`${a.stop_bid_p50_ms} ms`, `barge-in → silence p50, n=${a.stop_bid_n}`, '/evidence#stop'),
      f ? stat(`${f.false_sold_k}/${f.false_sold_n}`, 'false SOLD on non-bid clips, releases 9–13', '/evidence#false') : null,
      stat(`${((f || a).bid_to_sold_p50_ms / 1000).toFixed(1)} s`, `bid → SOLD p50, n=${(f || a).bid_to_sold_n}${f ? ' (releases 9–13)' : ''}`, '/evidence#stop'));
  }
  const phone = today?.phone || (await (await fetch('/api/config')).json().catch(() => ({}))).phone || '';
  el.append(h('div', { class: 'call' }, phone ? h('a', { href: `tel:${phone}`, class: 'tap', text: `Call ${fmtPhone(phone)}` }) : 'Call the saleroom', ' · ', h('a', { href: '/judge', class: 'tap', text: 'or click to call' })));
  if (a) el.append(h('div', { class: 'scope', text: 'Measured on synthetic voices over the browser Voice SDK path (no phone network hop, no human callers). ' }, h('a', { href: '/evidence', text: 'Method and every table' })));
}

openEvents('/events', {
  line: l => { if (l.sold && !soldAt.has(l.id)) soldAt.set(l.id, Date.now()); lines.set(l.id, l); render(); },
  gone: g => { const l = lines.get(g.id); if (l && l.sold && l.sold.price != null && !l.bench) frozen = { ...l, idle: true, state: 'sold', at: new Date(soldAt.get(g.id) ?? Date.now()).toISOString(), keptAt: soldAt.get(g.id) ?? Date.now(), paddle: l.sold.outcome === 'sold_caller' ? l.paddle : null }; lines.delete(g.id); soldAt.delete(g.id); render(); },
  sold: s => { if (!s.bench) loadToday(); },
});
loadToday();
