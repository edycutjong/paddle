// The bid matcher: code, not the language model, decides whether the caller bid.
// A bid is the whole word "mine" in a SHORT utterance: at most 3 words, no question mark, not opening with a question
// or instruction word, and every other word from a small bid vocabulary. "Mine!", "It's mine", "That one's mine" bid;
// "Say mine?", "Same mine?" (STT's version of it), "Do I shout mine?" and "mind" do not. A repeated "mine" counts once,
// so an excited "Mine! Mine! Mine! Mine!" is one bid, not a four-word sentence. Because "Mine? What does that
// mean?" is one word at its first partial, a candidate is only a bid once it is confirmed short: the prompt's turnState
// is `end` (or last:true), or CONFIRM_MS pass with no longer partial.
import { norm } from './words.ts';

export const BID_WORD = 'mine';
/** P1b real calls: a question's next partial came up to 500 ms after a bare "Mine." partial ("Mine." → "Mine. What",
 *  F03), so the spec's 250 ms confirmation could sell on a question. 600 ms delays only the hammer line: the price
 *  was fixed at the interrupt. */
export const CONFIRM_MS = 600;
/** Every word of a bid other than "mine" must be one of these (P1b: STT turned "Say mine?" into "Same mine?", which
 *  passed an opener blacklist). */
const BID_VOCAB = new Set(['mine', 'its', 'it', 'thats', 'that', 'ones', 'one', 'this', 'yes', 'yeah', 'yep', 'oh', 'ok', 'okay',
  'me', 'right', 'here', 'sold', 'all', 'definitely', 'please']);
const OPENERS = new Set(['say', 'do', 'what', 'how', 'when', 'should', 'can', 'is', 'so', 'why', 'where', 'does',
  'did', 'if', 'who', 'shall', 'could', 'would', 'will', 'which', 'wait', 'hang', 'not', 'no', 'don', 'dont']);

export type BidCheck = 'bid' | 'candidate-too-long' | 'opener' | 'no-word' | 'question-mark' | 'other-word';

/** Classify one prompt text. 'bid' means: a bid IF confirmed short. */
export function checkBid(text: string): BidCheck {
  const w = norm(text.replace(/['’]/g, '')).split(' ').filter(Boolean)
    .filter((x, i, a) => !(x === BID_WORD && a[i - 1] === BID_WORD));
  if (!w.includes(BID_WORD)) return 'no-word';
  if (/\?/.test(text)) return 'question-mark';
  if (w.length > 3) return 'candidate-too-long';
  if (OPENERS.has(w[0])) return 'opener';
  if (!w.every(x => BID_VOCAB.has(x))) return 'other-word';
  return 'bid';
}

export const isBidText = (t: string) => checkBid(t) === 'bid';

/** Fillers and backchannels that are never a question worth a language-model call. */
const FILLER = new Set(['uh', 'um', 'umm', 'hmm', 'mm', 'mmm', 'mhm', 'uh huh', 'uhhuh', 'ah', 'oh', 'er', 'erm',
  'huh', 'hm', 'ok', 'okay', 'yeah', 'yes', 'right', 'sure', 'cough', 'ahem', 'mm hmm', 'oops']);

export function isFiller(text: string): boolean {
  const n = norm(text);
  if (!n) return true;
  if (FILLER.has(n)) return true;
  return n.split(' ').every(w => FILLER.has(w));
}

export const isYes = (t: string) => /\b(yes|yeah|yep|yup|i do|go|bye|goodbye)\b/.test(norm(t));
