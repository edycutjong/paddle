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
if (A) document.getElementById('scope').textContent = A.scope + '.';

let rule = 'prod';
function accuracy() {
  const sold = rows.filter(r => r.outcome === 'sold_caller');
  const strict = sold.filter(r => r.exact === 'True' || r.exact === 'False');
  const prod = sold.filter(r => r.correct === 'True' || r.correct === 'False');
  const set = rule === 'prod' ? prod : strict;
  const k = set.filter(r => (rule === 'prod' ? r.correct : r.exact) === 'True').length, n = set.length;
  const [lo, hi] = wilson(k, n);
  const t = document.getElementById('acc'); t.replaceChildren(head('Rule', 'Correct', 'N', '95 % Wilson interval', 'Scope'),
    h('tbody', {}, tr(rule === 'prod' ? 'A2 + tie to the bidder' : 'A2 strict', `${k}/${n}`, n, `${pct(lo)} – ${pct(hi)}`, rule === 'prod' ? 'all caller sales, 1 genuine tie judged by tie_ok' : 'exact matches only; the genuine tie is not scored')));
  const ties = sold.filter(r => r.ambiguous === 'True').length;
  const dist = document.getElementById('dist'); dist.replaceChildren();
  const zero = set.filter(r => r.error_steps === '0').length, tie = rule === 'prod' ? set.filter(r => r.tie_ok === 'True').length : 0;
  const other = n - zero - tie;
  const max = Math.max(zero, tie, other, 1);
  for (const [label, v] of [['0 steps', zero], ['tie → bidder (judged by tie_ok)', tie], ['> 0 steps', other]])
    dist.append(h('div', { class: 'bar' }, h('i', { style: false }), h('span', { text: `${label}: ${v}` })));
  [...dist.querySelectorAll('i')].forEach((el, i) => { el.style.width = Math.max(2, Math.round(([zero, tie, other][i] / max) * 260)) + 'px'; });
  dist.append(h('p', { class: 'hint', text: `${ties} of ${sold.length} caller sales were flagged ambiguous (a cut-in near a price boundary); each was resolved in the caller's favour and spoken as a tie.` }));
}
accuracy();
for (const [id, v] of [['r-prod', 'prod'], ['r-strict', 'strict']]) document.getElementById(id).addEventListener('click', () => {
  rule = v; document.getElementById('r-prod').setAttribute('aria-pressed', String(v === 'prod')); document.getElementById('r-strict').setAttribute('aria-pressed', String(v === 'strict')); accuracy();
});

if (A) {
  document.getElementById('lat').replaceChildren(head('Measure', 'N', 'p50', 'p95'), h('tbody', {},
    tr('Barge-in → silence (bid cut-in to the agent going quiet)', A.stop_bid_n, `${A.stop_bid_p50_ms} ms`, `${A.stop_bid_p95_ms} ms`),
    tr('Bid → SOLD (bid onset to the hammer line)', A.bid_to_sold_n, `${A.bid_to_sold_p50_ms} ms`, `${A.bid_to_sold_p95_ms} ms`),
    tr('Turn gap on a spoken answer', A.turn_gap_n, `${A.turn_gap_p50_ms} ms`, `${A.turn_gap_p95_ms} ms`),
    tr('Language-model first token (from Fly, iad)', A.llm_ttft_n, `${A.llm_ttft_p50_ms} ms`, `${A.llm_ttft_p95_ms} ms`)));
  const [al, ah] = wilson(A.false_sold_k, A.false_sold_n);
  const fs = [tr('All 32 calls, earlier bid matcher included', `${A.false_sold_k}/${A.false_sold_n}`, `upper bound ${pct(A.false_sold_wilson95_hi)}`, 'the early matcher sold 3 of 40 non-bid clips')];
  if (F) fs.push(tr('Final matcher (release 9 and later)', `${F.false_sold_k}/${F.false_sold_n}`, `upper bound ${pct(F.false_sold_wilson95_hi)}`, 'zero false sales; the bound is wide because N is small'));
  document.getElementById('fs').replaceChildren(head('Set', 'False SOLD', '95 % interval', 'Note'), h('tbody', {}, ...fs));
}
