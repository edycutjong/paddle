import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBid, isBidText, isFiller } from '../src/bid.ts';

test('bids: the whole word "mine" in a short utterance', () => {
  for (const t of ['Mine!', 'Mine.', 'mine', "It's mine", "That one's mine", 'MINE MINE', 'Yes, mine!']) assert.equal(isBidText(t), true, t);
});

test('item 16 + 13: questions containing "mine", and "mind", never bid', () => {
  for (const t of ['Say mine?', 'Do I shout mine?', 'So when do I say mine?', 'Mine? What does that mean?', 'mind', 'Never mind',
    'What is mine?', 'How do I say mine', 'Is it mine?', 'uh-huh', 'Hmm', 'minecraft', 'Wait, mine?', 'No, not mine']) {
    assert.equal(isBidText(t), false, t);
  }
  assert.equal(checkBid('Mine? What does that mean?'), 'candidate-too-long');
  assert.equal(checkBid('Say mine?'), 'opener');
  assert.equal(checkBid('mind'), 'no-word');
});

test('fillers and backchannels are recognised without a model call', () => {
  for (const t of ['uh-huh', 'Mm.', 'hmm', 'um, uh', '', 'Okay.']) assert.equal(isFiller(t), true, t);
  for (const t of ['How old is it?', 'mine', 'Let me have it for fifty']) assert.equal(isFiller(t), false, t);
});
