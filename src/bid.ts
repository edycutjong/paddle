// The bid matcher: code, not the language model, decides whether the caller bid.
// A bid is the whole word "mine" in a SHORT utterance: at most 3 words, not opening with a question or instruction
// word. "Mine!", "It's mine", "That one's mine" bid; "Say mine?", "Do I shout mine?", "So when do I say mine?" and
// "mind" do not. Because "Mine? What does that mean?" is one word at its first partial, a candidate is only a bid
// once it is confirmed short: the prompt's turnState is `end` (or last:true), or 250 ms pass with no longer partial.
import { norm } from './words.ts';

export const BID_WORD = 'mine';
export const CONFIRM_MS = 250;
const OPENERS = new Set(['say', 'do', 'what', 'how', 'when', 'should', 'can', 'is', 'so', 'why', 'where', 'does',
  'did', 'if', 'who', 'shall', 'could', 'would', 'will', 'which', 'wait', 'hang', 'not', 'no', 'don', 'dont']);

export type BidCheck = 'bid' | 'candidate-too-long' | 'opener' | 'no-word';

/** Classify one prompt text. 'bid' means: a bid IF confirmed short. */
export function checkBid(text: string): BidCheck {
  const w = norm(text.replace(/'/g, '')).split(' ').filter(Boolean);
  if (!w.includes(BID_WORD)) return 'no-word';
  if (w.length > 3) return 'candidate-too-long';
  if (OPENERS.has(w[0])) return 'opener';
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
