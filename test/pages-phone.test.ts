import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withPhone } from '../src/pages.ts';

const html = fs.readFileSync(new URL('../public/judge.html', import.meta.url));

test('/judge carries the formatted number in its HTML', () => {
  const out = String(withPhone(html, '+14058644630'));
  assert.match(out, /href="tel:\+14058644630">\+1 \(405\) 864-4630</);
  assert.doesNotMatch(out, /Dial the saleroom<\/a>/);
});

test('/judge is unchanged when no valid number is configured', () => {
  assert.equal(withPhone(html, ''), html);
  assert.equal(withPhone(html, 'not-a-number'), html);
});
