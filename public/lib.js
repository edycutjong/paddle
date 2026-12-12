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

/** The saleroom clock + heard tape + caption, rendered into `root`. Returns update(view).
 *  opts: svgClass / tapeClass rename the two blocks (a second, non-live dial on a page keeps its own classes so the
 *  live dial stays the page's first `.dial`); announce:false leaves screen-reader announcements to the page itself. */
export function createDial(root, opts = {}) {
  const svg = s('svg', { class: opts.svgClass || 'dial', viewBox: '0 0 640 640', role: 'img' });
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
  const live = opts.announce === false ? h('p', { class: 'sr-only' }) : h('p', { class: 'sr-only', 'aria-live': 'polite', role: 'status' });
  const caption = h('p', { class: 'arc-caption' });
  const tape = h('div', { class: opts.tapeClass || 'tape', role: 'group', 'aria-label': 'Heard tape' });
  const count = h('div', { class: 'eyebrow linecount', hidden: true });
  root.append(count, svg, caption, tape, live);
  let lastKey = '';

  function update(v) {
    // v = { line, lineCount?, lineIndex? } — line is a LineState, or a frozen past hammer shaped like one (line.idle).
    const line = v.line || null;
    const ladder = line?.ladder || [];
    const p = line ? line.price : null;
    const st = line ? line.state : 'connected';
    const idx = line ? bulbIndex(p, ladder) : -1;
    const lotNo = line?.lot?.lotNo;
    const roomSale = line && line.sold && line.sold.outcome === 'sold_room';
    const who = line && (roomSale ? 'THE ROOM' : line.paddle ? `PADDLE ${line.paddle}` : '');
    lot.textContent = line ? (lotNo ? `LOT ${lotNo} · ${who}` : `${who} · ON THE LINE`) : 'THE TELEPHONE SALEROOM';
    price.textContent = p == null ? '—' : String(p);
    const [word, cls] = STATE_WORD[st] || STATE_WORD.connected;
    state.textContent = line ? word : 'LINE OPEN'; state.setAttribute('class', `state ${line ? cls : 'small'}`);
    const sold = st === 'sold';
    for (let i = 0; i < BULBS; i++) {
      const b = bulbs[i];
      let fill = 'var(--dim)', op = '1', rad = 7;
      if (idx >= 0) {
        if (sold) { if (i < idx) { fill = 'var(--before)'; op = '.35'; } else if (i === idx) { fill = 'var(--after)'; rad = 11; } }
        else if (i < idx) fill = 'var(--before)'; else if (i === idx) { fill = 'var(--before)'; rad = 11; }
      }
      b.style.fill = fill; b.style.opacity = op; b.setAttribute('r', rad);
      b.style.stroke = (idx >= 0 && i === idx && sold) ? 'var(--before)' : 'none'; b.style.strokeWidth = '3';
      b.classList.toggle('stop', idx >= 0 && i === idx && sold);
    }
    const label = p == null ? 'Auction clock, no price yet.' : `Auction clock at ${p}${sold ? ', sold' : ''}.`;
    svg.setAttribute('aria-label', label);
    const dark = BULBS - 1 - idx;   // bulbs after the stop: the prices that had not been played when the cut-in was reported
    caption.textContent = idx >= 0 && dark > 8 && (sold || st === 'frozen') && line.sold?.outcome !== 'sold_room' && line.exactLadder !== false
      ? `The dark arc: ${dark} bulbs of lower prices that had not been played when the call reported the cut-in (the played-text report from ConversationRelay).` : '';
    count.hidden = !(v.lineCount > 1);
    if (v.lineCount > 1) count.textContent = `line ${v.lineIndex} of ${v.lineCount} · every caller has their own clock`;
    renderTape(tape, line);
    const key = st + ':' + p;
    if (key !== lastKey) { lastKey = key; live.textContent = sold && p != null ? `Sold at ${p}.` : st === 'frozen' ? 'Clock stopped.' : ''; }
  }
  return { update };
}

function splitHeard(text, heard) {
  const t = text.trim(), hd = (heard || '').trim();
  if (!hd) return ['', t];                       // none of the phrase had played: all of it is unheard
  if (t.toLowerCase().startsWith(hd.toLowerCase())) return [t.slice(0, hd.length), t.slice(hd.length)];
  return [hd, ''];
}

export const RULE_WHY = {
  'A2': 'priced at the last price ConversationRelay reported played in full',
  'A2+tie': 'the cut-in landed inside a price: the tie goes to the bidder',
  'unaligned': 'the cut-in text did not match the clock, so the price before the latest phrase applies',
  'no-interrupt': 'a keypad or gap bid with no interrupt: priced at the last phrase confirmed played or timed to have finished',
};

function renderTape(el, line) {
  el.replaceChildren();
  if (!line) { el.append(h('div', { class: 'empty', text: 'Line open. Call to start the clock.' })); return; }
  const phrases = line.tape.slice(-6);
  if (!phrases.length && !line.sold) { el.append(h('div', { class: 'empty', text: line.state === 'connected' ? 'A call is connecting.' : 'The auctioneer is describing the lot.' })); return; }
  if (!phrases.length) el.append(h('div', { class: 'empty', text: 'No clock phrases are on the tape for this lot.' }));
  const firstUnplayed = phrases.find(p => !p.played);
  for (const [i, p] of phrases.entries()) {
    const row = h('span', { class: 'row' });
    if (line.cut && line.cut.seq === p.seq) {
      const [a, b] = splitHeard(p.text, line.cut.heard);
      if (a) row.append(h('span', { class: 'heard', text: a }));
      row.append(h('span', { class: 'cut', title: 'Where ConversationRelay reported the cut-in', role: 'presentation' }));
      if (b) row.append(h('span', { class: 'unheard', text: b }));
    } else if (p.played) row.append(h('span', { class: 'heard', text: p.text }));
    else if (line.state === 'clock' && firstUnplayed && firstUnplayed.seq === p.seq) row.append(h('span', { class: 'pending', text: p.text }));
    else if (phrases.slice(i + 1).some(q => q.price === p.price)) row.append(h('span', { class: 'repeated', text: p.text }), h('span', { class: 'note', text: ' (cut off, then repeated)' }));
    else row.append(h('span', { class: 'unheard', text: p.text }));
    el.append(row);
  }
  if (line.sold && line.sold.outcome === 'sold_caller') {
    const why = RULE_WHY[line.sold.rule] || 'priced by the clock in code';
    el.append(h('div', { class: 'why', text: `${line.sold.heard ? 'ConversationRelay reported “' + line.sold.heard.trim() + '” played · ' : ''}${why} · rule ${line.sold.rule || 'n/a'} · price decided in code, not by the language model.` }));
  } else if (line.sold && line.sold.outcome === 'sold_room') {
    el.append(h('div', { class: 'why', text: 'No bid: the room took it at its reserve (the room bidders are characters).' }));
  }
  if (line.idle) el.append(h('div', { class: 'why', text: `${line.at ? 'Last hammer ' + fmtEt(line.at) + ' ET. ' : ''}Line open. Call to start the clock.` }));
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
  if (sold && sold.price != null) el.append(h('div', { class: sold.outcome === 'sold_room' ? 'dot room' : 'dot', role: 'img', 'aria-label': `${sold.outcome === 'sold_room' ? 'Sold to the room' : 'Sold'} at ${sold.price}` }, String(sold.price)));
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
