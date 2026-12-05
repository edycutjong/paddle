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
  assert.equal(checkBid('Mine? What does that mean?'), 'question-mark');
  assert.equal(checkBid('Mine. What does that'), 'candidate-too-long');
  assert.equal(checkBid('Same mine'), 'other-word');
  assert.equal(checkBid('Say mine?'), 'question-mark'); assert.equal(checkBid('Say mine'), 'opener');
  assert.equal(checkBid('mind'), 'no-word');
});

test('fillers and backchannels are recognised without a model call', () => {
  for (const t of ['uh-huh', 'Mm.', 'hmm', 'um, uh', '', 'Okay.', 'Never mind.', 'Sorry.', 'forget it']) assert.equal(isFiller(t), true, t); // G03-r03: "Never mind." went to the model as leave
  for (const t of ['How old is it?', 'mine', 'Let me have it for fifty']) assert.equal(isFiller(t), false, t);
});

test('real-call transcripts (P1b): every true bid sold, every question did not', () => {
  for (const t of ['Mine.', "It's mine.", 'Mine!', 'Yes, mine.']) assert.equal(isBidText(t), true, t);
  for (const t of ['Same mine?', 'Do I shop mine?', 'Mine? What', 'Mine. What', 'Mine. What does', 'Say mine?', 'Mine?', 'Same mine'])
    assert.equal(isBidText(t), false, t);
});

test('an excited repeated "mine" is one bid, and "please" does not cancel it', () => {
  for (const t of ['Mine! Mine! Mine! Mine!', 'Mine, mine, mine, mine, mine.', 'Oh, mine mine mine!', 'Mine, please.', 'Mine please'])
    assert.equal(isBidText(t), true, t);
  // Repetition never lets a question or an instruction through.
  for (const t of ['Mine? Mine? Mine?', 'Say mine mine mine', 'Mine mine. What does that mean', 'Please say mine'])
    assert.equal(isBidText(t), false, t);
});

test('the leave question: "go on" and "no, keep going" stay; only a real yes leaves', async () => {
  const { isYes } = await import('../src/bid.ts');
  for (const t of ['Yes.', 'Yeah, bye.', 'Goodbye', 'Yes, I have to go.', 'Sure.']) assert.equal(isYes(t), true, t);
  for (const t of ['Go on.', 'No, keep going.', "I don't want to go.", 'Stay.', 'No.', 'Wait.', 'Carry on']) assert.equal(isYes(t), false, t);
});

test('"I\'ll go with the clock" stays', async () => {
  const { isYes } = await import('../src/bid.ts');
  assert.equal(isYes("I'll go with the clock."), false);
});
