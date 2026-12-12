import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// /evidence ships its scope sentence in the HTML so the page does not shift when the summary loads
// (Lighthouse CLS 0.377 on the p.hint below it before 2026-12-12). The static count must match the data.
test('evidence page: the static call count equals evidence/summary.json', () => {
  const html = readFileSync(new URL('../public/evidence.html', import.meta.url), 'utf8');
  const summary = JSON.parse(readFileSync(new URL('../evidence/summary.json', import.meta.url), 'utf8'));
  const m = html.match(/<span id="scope-n">(\d+)<\/span>/);
  assert.ok(m, 'scope count span present');
  assert.equal(Number(m[1]), summary.calls);
});
