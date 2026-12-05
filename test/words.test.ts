import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceWords, clockPhrase, norm } from '../src/words.ts';

test('prices are spelled exactly as the P0c spike measured them', () => {
  assert.equal(priceWords(300), 'three hundred');
  assert.equal(priceWords(180), 'one eighty');
  assert.equal(priceWords(220), 'two twenty');
  assert.equal(priceWords(205), 'two hundred five');
  assert.equal(priceWords(110), 'one hundred ten');
  assert.equal(priceWords(119), 'one hundred nineteen');
  assert.equal(priceWords(940), 'nine forty');
  assert.equal(priceWords(60), 'sixty');
  assert.equal(priceWords(45), 'forty five');
  assert.equal(priceWords(7), 'seven');
});

test('priceWords rejects anything a clock should never say', () => {
  for (const bad of [-1, 1000, 12.5, Number.NaN]) assert.throws(() => priceWords(bad), RangeError);
});

test('clock phrase is the measured template', () => {
  assert.equal(clockPhrase(180), 'Now at one eighty, who will take it? ');
});

test('norm strips punctuation and case', () => {
  assert.equal(norm('Now at One-Eighty, who will take it?'), 'now at one eighty who will take it');
});

test('paddle numbers are said saleroom-style', async () => {
  const { paddleWords } = await import('../src/words.ts');
  assert.equal(paddleWords(214), 'two fourteen'); assert.equal(paddleWords(205), 'two oh five'); assert.equal(paddleWords(300), 'three hundred');
  assert.equal(paddleWords(999), 'nine ninety nine');
});
