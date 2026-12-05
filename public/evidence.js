import { h } from '/static/lib.js';

function wilson(k, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [(c - m) / d, (c + m) / d];
}
const pct = x => (x * 100).toFixed(1) + ' %';
const tr = (...cells) => h('tr', {}, cells.map((c, i) => h(i ? 'td' : 'th', i ? { class: 'd', text: String(c) } : { scope: 'row', text: String(c) })));
const head = (...cols) => h('thead', {}, h('tr', {}, cols.map(c => h('th', { text: c }))));

const [sum, rows] = await Promise.all([fetch('/api/evidence/summary').then(r => r.json()), fetch('/api/evidence/rows').then(r => r.json())]);
const A = sum.all, F = sum.finalMatcher;
if (A) document.getElementById('scope').textContent = `${A.calls} test calls, every one a real ConversationRelay call. The callers were synthetic voices (macOS text-to-speech) placed through a browser, so no human voice and no phone-network leg is in these numbers.`;

let rule = 'prod';
function accuracy() {
  const sold = rows.filter(r => r.outcome === 'sold_caller');
  const strict = sold.filter(r => r.exact === 'True' || r.exact === 'False');
  const prod = sold.filter(r => r.correct === 'True' || r.correct === 'False');
  const set = rule === 'prod' ? prod : strict;
  const k = set.filter(r => (rule === 'prod' ? r.correct : r.exact) === 'True').length, n = set.length;
  const [lo, hi] = wilson(k, n);
  const t = document.getElementById('acc'); t.replaceChildren(head('Rule', 'Correct', 'N', '95 % Wilson interval', 'Scope'),
    h('tbody', {}, tr(rule === 'prod' ? 'A2 + tie to the bidder' : 'A2 strict', `${k}/${n}`, n, `${pct(lo)} – ${pct(hi)}`, rule === 'prod' ? 'every caller sale; the one genuine tie counts only if the audio shows the cut phrase had begun the next price' : 'exact matches only; the genuine tie is not scored')));
  const ties = sold.filter(r => r.ambiguous === 'True').length;
  const dist = document.getElementById('dist'); dist.replaceChildren();
  const zero = set.filter(r => r.error_steps === '0').length, tie = rule === 'prod' ? set.filter(r => r.tie_ok === 'True').length : 0;
  const other = n - zero - tie;
  const max = Math.max(zero, tie, other, 1);
  for (const [label, v] of [['0 steps', zero], ['tie: the cut-in landed inside a price, caller favoured', tie], ['non-zero steps', other]])
    dist.append(h('div', { class: 'bar' }, h('i', { style: false }), h('span', { text: `${label}: ${v}` })));
  [...dist.querySelectorAll('i')].forEach((el, i) => { el.style.width = Math.max(2, Math.round(([zero, tie, other][i] / max) * 260)) + 'px'; });
  const byRule = r => sold.filter(x => x.ambiguous === 'True' && x.rule === r).length;
  dist.append(h('p', { class: 'hint', text: `${ties} of ${sold.length} caller sales were flagged ambiguous: ${byRule('A2+tie')} sales labelled A2+tie by the resolver (${sold.filter(x => x.rule === 'A2+tie' && x.tie_flag_on_exact === 'True').length} carry the false tie label from an earlier resolver build: right price, wrong flag), ${byRule('unaligned')} cut-in texts that did not match the clock, ${byRule('no-interrupt')} keypad bids with no interrupt. ${sold.filter(x => x.tie_ok === 'True').length} was a genuine tie by the audio.` }));
}
accuracy();
for (const [id, v] of [['r-prod', 'prod'], ['r-strict', 'strict']]) document.getElementById(id).addEventListener('click', () => {
  rule = v; document.getElementById('r-prod').setAttribute('aria-pressed', String(v === 'prod')); document.getElementById('r-strict').setAttribute('aria-pressed', String(v === 'strict')); accuracy();
});

if (A) {
  const lat = [
    tr(`Barge-in → silence (bid cut-in to the agent going quiet), all ${A.calls ?? 32} calls`, A.stop_bid_n, `${A.stop_bid_p50_ms} ms`, `${A.stop_bid_p95_ms} ms`),
    tr(`Bid → SOLD (bid onset to the hammer line), all ${A.calls ?? 32} calls`, A.bid_to_sold_n, `${A.bid_to_sold_p50_ms} ms`, `${A.bid_to_sold_p95_ms} ms`)];
  if (F) lat.push(
    tr('Barge-in → silence, releases 9–13', F.stop_bid_n, `${F.stop_bid_p50_ms} ms`, `${F.stop_bid_p95_ms} ms`),
    tr('Bid → SOLD, releases 9–13 (the final bid matcher waits longer to confirm a bid)', F.bid_to_sold_n, `${F.bid_to_sold_p50_ms} ms`, `${F.bid_to_sold_p95_ms} ms`));
  lat.push(
    tr(`Turn gap on a spoken answer, all ${A.calls ?? 32} calls`, A.turn_gap_n, `${A.turn_gap_p50_ms} ms`, `${A.turn_gap_p95_ms} ms`),
    tr('Language-model first token (server log; the server runs near Twilio US-East)', A.llm_ttft_n, `${A.llm_ttft_p50_ms} ms`, `${A.llm_ttft_p95_ms} ms`));
  document.getElementById('lat').replaceChildren(head('Measure', 'N', 'p50', 'p95'), h('tbody', {}, ...lat));
  const [al, ah] = wilson(A.false_sold_k, A.false_sold_n);
  const fs = [tr(`All ${A.calls} calls, earlier bid matcher included`, `${A.false_sold_k}/${A.false_sold_n}`, `upper bound ${pct(A.false_sold_wilson95_hi)}`, 'the first bid matcher sold 3 of its 40 non-bid clips; it was replaced')];
  if (F) fs.push(tr('Final bid matcher (the last build)', `${F.false_sold_k}/${F.false_sold_n}`, `upper bound ${pct(F.false_sold_wilson95_hi)}`, 'zero false sales; the bound is wide because N is small'));
  document.getElementById('fs').replaceChildren(head('Set', 'False SOLD', '95 % interval', 'Note'), h('tbody', {}, ...fs));
}
