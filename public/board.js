import { h, createDial, renderCard, openEvents, fmtEt, fmtPhone } from '/static/lib.js';

const dial = createDial(document.getElementById('dialwrap'));
const card = document.getElementById('card');
const lines = new Map();           // id -> LineState (live)
let today = null, frozen = null;   // frozen = the last sold line, kept on screen after the call ends
const dayParam = new URLSearchParams(location.search).get('day');

function pick() {
  const arr = [...lines.values()].sort((a, b) => b.at - a.at);
  return { line: arr[0] || null, count: arr.length, index: arr.length ? 1 : 0 };
}

function render() {
  const { line, count } = pick();
  const idleSrc = !line ? (frozen || (today && (today.hammers[0] || today.last))) : null;
  const idleHammer = idleSrc ? (idleSrc.price != null && idleSrc.title ? idleSrc : { price: idleSrc.sold?.price, title: idleSrc.lot?.title, lotNo: idleSrc.lot?.lotNo, paddle: idleSrc.paddle, heard: idleSrc.sold?.heard }) : null;
  dial.update({ line, idleHammer, lineCount: count, lineIndex: 1 });
  if (line) renderCard(card, line.lot, line.state === 'sold' ? line.sold : null);
  else if (idleSrc) {
    const lot = idleSrc.lot || null;
    renderCard(card, lot, idleSrc.price != null ? { price: idleSrc.price, outcome: idleSrc.outcome } : null);
  } else renderCard(card, null);
  document.getElementById('housestate').textContent = line ? '— a call is on the line' : '— line open';
}

function row(hm) {
  const li = h('li', {},
    h('span', { class: 'd', text: fmtEt(hm.at) }),
    h('span', { class: 'd', text: hm.paddle ? `paddle ${hm.paddle}` : 'the room' }),
    h('span', {}, `${hm.lotNo} · ${hm.title}`),
    h('span', { class: 'd', text: String(hm.price) }));
  if (hm.heard || hm.tie) li.append(h('span', { class: 'heard' }, hm.heard ? `ConversationRelay played: “${hm.heard.trim()}”` : 'no cut-in',
    hm.tie ? h('span', { class: 'tie', text: 'tie → bidder' }) : null));
  return li;
}

function renderLists() {
  const hs = document.getElementById('hammers'); hs.replaceChildren();
  const bs = document.getElementById('bargains'); bs.replaceChildren();
  if (!today) return;
  document.getElementById('dayline').textContent = `Catalogue day ${today.day} · 3 lots · the catalogue changes at 9 a.m. ET`;
  hs.append(h('li', { class: 'head' }, h('span', { text: 'Time ET' }), h('span', { text: 'Paddle' }), h('span', { text: 'Lot' }), h('span', { text: 'Hammer' })));
  if (!today.hammers.length) {
    hs.append(h('li', {}, h('span', { class: 'empty-note', style: false, text: 'No hammer yet today. Be the first.' })));
    if (today.lastDay) hs.append(h('li', {}, h('a', { href: `/?day=${today.lastDay}`, class: 'tap', text: `See the last real results (${today.lastDay})` })));
  } else for (const hm of today.hammers) hs.append(row(hm));
  if (!today.bargains.length) bs.append(h('li', {}, h('span', { class: 'empty-note', text: 'No bargain yet. A bargain is a hammer under the estimate.' })));
  else for (const b of today.bargains) bs.append(h('li', {}, h('span', { class: 'd', text: `paddle ${b.paddle}` }), h('span', {}, `${b.lotNo} · ${b.title}`), h('span', { class: 'd', text: `${b.under} under` })));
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
      stat(`${a.heard_correct_k}/${a.heard_correct_n}`, 'heard price correct (68 exact + 1 tie)', '/evidence#heard'),
      stat(`${a.stop_bid_p50_ms} ms`, `barge-in → silence p50, n=${a.stop_bid_n}`, '/evidence#stop'),
      f ? stat(`${f.false_sold_k}/${f.false_sold_n}`, 'false SOLD, final matcher', '/evidence#false') : null,
      stat(`${(a.bid_to_sold_p50_ms / 1000).toFixed(1)} s`, `bid → SOLD p50, n=${a.bid_to_sold_n}`, '/evidence#stop'));
  }
  const phone = today?.phone || (await (await fetch('/api/config')).json().catch(() => ({}))).phone || '';
  el.append(h('div', { class: 'call' }, phone ? h('a', { href: `tel:${phone}`, class: 'tap', text: `Call ${fmtPhone(phone)}` }) : 'Call the saleroom', ' · ', h('a', { href: '/judge', class: 'tap', text: 'or click to call' })));
  if (a) el.append(h('div', { class: 'scope', text: 'Measured on synthetic voices over the browser Voice SDK path (no phone network hop, no human callers). ' }, h('a', { href: '/evidence', text: 'Method and every table' })));
}

openEvents('/events', {
  line: l => { lines.set(l.id, l); render(); },
  gone: g => { const l = lines.get(g.id); if (l && l.sold && l.sold.price != null && !l.bench) frozen = { price: l.sold.price, title: l.lot?.title, lotNo: l.lot?.lotNo, paddle: l.sold.outcome === 'sold_caller' ? l.paddle : null, heard: l.sold.heard, lot: l.lot, outcome: l.sold.outcome }; lines.delete(g.id); render(); },
  sold: s => { if (!s.bench) loadToday(); },
});
loadToday();
