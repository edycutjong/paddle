// Shared renderers: the stopped clock (100-bulb dial), the heard tape and the catalogue card. DOM only through
// createElement/textContent (nothing from the wire is ever parsed as HTML).
const NS = 'http://www.w3.org/2000/svg';
const BULBS = 100;

export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null) e.append(c);
  return e;
}
const s = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };

export const fmtEt = iso => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

/** Bulb index a price maps to on a ladder (start = bulb 0, floor = bulb 99). */
export function bulbIndex(price, ladder) {
  if (price == null || !ladder || ladder.length < 2) return -1;
  const top = ladder[0], floor = ladder[ladder.length - 1];
  if (top === floor) return 0;
  return Math.max(0, Math.min(BULBS - 1, Math.round(((top - price) / (top - floor)) * (BULBS - 1))));
}

const STATE_WORD = {
  connected: ['LINE OPEN', 'small'], intro: ['LOT ON THE BLOCK', 'small'], clock: ['CLOCK RUNNING', 'small'],
  frozen: ['CLOCK STOPPED', 'small'], sold: ['Sold', 'sold'], ended: ['LINE CLOSED', 'small'],
};

/** The saleroom clock + heard tape + caption, rendered into `root`. Returns update(view). */
export function createDial(root) {
  const svg = s('svg', { class: 'dial', viewBox: '0 0 640 640', role: 'img' });
  const g = s('g');
  const cx = 320, cy = 320, r = 292, bulbs = [];
  for (let i = 0; i < BULBS; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / BULBS;
    const c = s('circle', { class: 'bulb', cx: (cx + r * Math.cos(a)).toFixed(1), cy: (cy + r * Math.sin(a)).toFixed(1), r: 7 });
    c.style.fill = 'var(--dim)'; g.append(c); bulbs.push(c);
  }
  const lot = s('text', { class: 'lotno', x: 320, y: 190, 'text-anchor': 'middle' });
  const price = s('text', { class: 'price', x: 320, y: 370, 'text-anchor': 'middle' });
  const state = s('text', { class: 'state small', x: 320, y: 450, 'text-anchor': 'middle' });
  svg.append(g, lot, price, state);
  const live = h('p', { class: 'sr-only', 'aria-live': 'polite', role: 'status' });
  const caption = h('p', { class: 'arc-caption' });
  const tape = h('div', { class: 'tape', 'aria-label': 'Heard tape' });
  const count = h('div', { class: 'eyebrow linecount', hidden: true });
  root.append(count, svg, caption, tape, live);
  let lastKey = '';

  function update(v) {
    // v = { line, idleHammer?, lineCount?, lineIndex? } — line is a LineState, idleHammer a frozen last sale, both optional.
    const line = v.line || null;
    const idle = !line && v.idleHammer;
    const ladder = line?.ladder || [];
    const p = line ? line.price : idle ? v.idleHammer.price : null;
    const st = line ? line.state : idle ? 'sold' : 'connected';
    const idx = line ? bulbIndex(p, ladder) : -1;
    const lotNo = line?.lot?.lotNo ?? v.idleHammer?.lotNo;
    lot.textContent = line ? (lotNo ? `LOT ${lotNo} · PADDLE ${line.paddle}` : `PADDLE ${line.paddle} · ON THE LINE`)
      : idle ? `LOT ${lotNo} · ${v.idleHammer.paddle ? 'PADDLE ' + v.idleHammer.paddle : 'THE ROOM'}` : 'THE TELEPHONE SALEROOM';
    price.textContent = p == null ? '—' : String(p);
    const [word, cls] = STATE_WORD[st] || STATE_WORD.connected;
    state.textContent = line || idle ? word : 'LINE OPEN'; state.setAttribute('class', `state ${line || idle ? cls : 'small'}`);
    for (let i = 0; i < BULBS; i++) {
      const b = bulbs[i], sold = st === 'sold' || (idle && !line);
      let fill = 'var(--dim)', op = '1', rad = 7;
      if (idx >= 0) {
        if (sold) { if (i < idx) { fill = 'var(--before)'; op = '.35'; } else if (i === idx) { fill = 'var(--after)'; rad = 11; } }
        else if (i < idx) fill = 'var(--before)'; else if (i === idx) { fill = 'var(--before)'; rad = 11; }
      } else if (idle) { /* idle with no ladder: unlit */ }
      b.style.fill = fill; b.style.opacity = op; b.setAttribute('r', rad);
      b.style.stroke = (idx >= 0 && i === idx && sold) ? 'var(--before)' : 'none'; b.style.strokeWidth = '3';
      b.classList.toggle('stop', idx >= 0 && i === idx && sold);
    }
    const label = p == null ? 'Auction clock, no price yet.' : `Auction clock at ${p}${st === 'sold' ? ', sold' : ''}.`;
    svg.setAttribute('aria-label', label);
    caption.textContent = idx >= 0 && (st === 'sold' || st === 'frozen')
      ? 'The dark arc: prices not yet played when the call reported the cut-in (the played-text report from ConversationRelay).' : '';
    count.hidden = !(v.lineCount > 1);
    if (v.lineCount > 1) count.textContent = `line ${v.lineIndex} of ${v.lineCount} · every caller has a private clock`;
    renderTape(tape, line, idle ? v.idleHammer : null);
    const key = st + ':' + p;
    if (key !== lastKey) { lastKey = key; live.textContent = st === 'sold' && p != null ? `Sold at ${p}.` : st === 'frozen' ? 'Clock stopped.' : ''; }
  }
  return { update };
}

function splitHeard(text, heard) {
  const t = text.trim(), hd = (heard || '').trim();
  if (hd && t.toLowerCase().startsWith(hd.toLowerCase())) return [t.slice(0, hd.length), t.slice(hd.length)];
  return [hd, ''];
}

const RULE_WHY = {
  'A2': 'priced at the last price ConversationRelay reported played in full',
  'A2+tie': 'the cut-in landed inside a price: the tie goes to the bidder',
  'unaligned': 'the cut-in text did not match the clock, so the last price heard in full applies',
  'no-interrupt': 'a keypad or gap bid with no interrupt: priced at the last phrase confirmed played',
};

function renderTape(el, line, idleHammer) {
  el.replaceChildren();
  if (!line) {
    el.append(h('div', { class: 'empty', text: idleHammer
      ? `Last hammer: ${idleHammer.title}, ${idleHammer.price}${idleHammer.heard ? ' · heard “' + idleHammer.heard.trim() + '”' : ''}. Line open. Call to start the clock.`
      : 'Line open. Call to start the clock.' }));
    return;
  }
  const phrases = line.tape.slice(-6);
  if (!phrases.length) { el.append(h('div', { class: 'empty', text: line.state === 'connected' ? 'A call is connecting.' : 'The auctioneer is describing the lot.' })); return; }
  const firstUnplayed = phrases.find(p => !p.played);
  for (const p of phrases) {
    const row = h('span', { class: 'row' });
    if (line.cut && line.cut.seq === p.seq) {
      const [a, b] = splitHeard(p.text, line.cut.heard);
      if (a) row.append(h('span', { class: 'heard', text: a }));
      row.append(h('span', { class: 'cut', title: 'Where ConversationRelay reported the cut-in', role: 'presentation' }));
      if (b) row.append(h('span', { class: 'unheard', text: b }));
    } else if (p.played) row.append(h('span', { class: 'heard', text: p.text }));
    else if (line.state === 'clock' && firstUnplayed && firstUnplayed.seq === p.seq) row.append(h('span', { class: 'pending', text: p.text }));
    else row.append(h('span', { class: 'unheard', text: p.text }));
    el.append(row);
  }
  if (line.sold && line.sold.outcome === 'sold_caller') {
    const why = RULE_WHY[line.sold.rule] || 'priced by the clock in code';
    el.append(h('div', { class: 'why', text: `${line.sold.heard ? 'ConversationRelay reported “' + line.sold.heard.trim() + '” played · ' : ''}${why} · rule ${line.sold.rule || 'n/a'} · the language model did not set this price.` }));
  } else if (line.sold && line.sold.outcome === 'sold_room') {
    el.append(h('div', { class: 'why', text: 'No bid: the room took it at its reserve (the room bidders are characters).' }));
  }
}

/** The catalogue card for a lot (or the empty frame). */
export function renderCard(el, lot, sold) {
  el.replaceChildren();
  if (!lot) {
    el.append(h('div', { class: 'ph' }, h('span', { text: 'Today’s three lots come from The Met’s Open Access collection. The card appears when the lot goes on the block.' })),
      h('div', { class: 'eyebrow', text: 'Catalogue' }), h('h2', { text: 'No lot on the block' }),
      h('div', { class: 'meta', text: 'Call the saleroom and the first lot is announced.' }));
    return;
  }
  if (sold && sold.price != null) el.append(h('div', { class: 'dot' }, String(sold.price), h('small', { text: sold.outcome === 'sold_room' ? 'ROOM' : 'SOLD' })));
  const img = h('img', { src: lot.img, alt: `${lot.title}${lot.date ? ', ' + lot.date : ''}`, loading: 'lazy', width: 800, height: 600 });
  const ph = h('div', { class: 'ph' }, img);
  img.addEventListener('error', () => ph.replaceChildren(h('span', { text: 'Image from The Met Open Access is loading or unavailable.' })));
  const med = (lot.medium || '').length > 110 ? lot.medium.slice(0, 107) + '…' : lot.medium;
  el.append(ph, h('div', { class: 'eyebrow', text: `Lot ${lot.lotNo}` }), h('h2', { text: lot.title }),
    h('div', { class: 'meta', text: [lot.maker, lot.date, med].filter(Boolean).join(' · ') }),
    lot.estLow != null ? h('div', { class: 'est' }, `Estimate ${lot.estLow}–${lot.estHigh} `, h('small', { text: '(game value)' })) : null,
    h('div', { class: 'credit' }, 'The Metropolitan Museum of Art, Open Access (CC0)' + (lot.credit ? ' · ' + lot.credit : '') + ' · ',
      h('a', { href: lot.url, rel: 'noopener', target: '_blank', text: 'object page' })));
}

/** EventSource with a visible reconnect. `on` maps event name → handler(data). */
export function openEvents(url, on, onState) {
  let es;
  const connect = () => {
    es = new EventSource(url);
    es.addEventListener('ready', () => onState && onState('live'));
    es.onerror = () => onState && onState('reconnecting');
    for (const [k, fn] of Object.entries(on)) es.addEventListener(k, e => { try { fn(JSON.parse(e.data)); } catch { /* malformed frame */ } });
  };
  connect();
  return { close: () => es && es.close() };
}

export const money = n => (n == null ? '—' : String(n));
export const pct = (k, n) => `${k}/${n}`;
export function fmtPhone(e164) {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164 || '');
  return m ? `+1 (${m[1]}) ${m[2]}-${m[3]}` : e164 || '';
}
