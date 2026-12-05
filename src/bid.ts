// The bid matcher: code, not the language model, decides whether the caller bid.
// A bid is the whole word "mine" in a SHORT utterance: at most 3 words, no question mark, not opening with a question
// or instruction word, and every other word from a small bid vocabulary. "Mine!", "It's mine", "That one's mine" bid;
// "Say mine?", "Same mine?" (STT's version of it), "Do I shout mine?" and "mind" do not. A repeated "mine" counts once,
// so an excited "Mine! Mine! Mine! Mine!" is one bid, not a four-word sentence. Because "Mine? What does that
// mean?" is one word at its first partial, a candidate is only a bid once it is confirmed short: the prompt's turnState
// is `end` (or last:true), or CONFIRM_MS pass with no longer partial.
import { norm } from './words.ts';

export const BID_WORD = 'mine';
/** The rules, in the one wording every caller hears (greeting, rules questions, and any model attempt at explaining them). */
export const RULES_LINE = 'Shout mine, or press any key, and you buy at the last price you heard.';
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

/** Dismissals: nothing to answer and no wish to leave (real call G03-r03: "Never mind." went to the model as "leave"). */
const DISMISS = new Set(['never mind', 'nevermind', 'sorry', 'nothing', 'forget it', 'no nothing', 'oh sorry', 'sorry never mind']);

export function isFiller(text: string): boolean {
  const n = norm(text);
  if (!n) return true;
  if (FILLER.has(n) || DISMISS.has(n)) return true;
  return n.split(' ').every(w => FILLER.has(w));
}

/** The answer to "Leaving the saleroom? Say yes to go, or stay for the clock." "Go on", "no, keep going" and "I don't
 *  want to go" mean stay: any negation or carry-on word wins over a yes-word. */
export function isYes(t: string): boolean {
  const s = norm(t.replace(/['’]/g, ''));
  if (/\b(no|nope|nah|not|dont|stay|keep|carry|continue|wait|hold|go on|going on|clock|bid|bidding)\b/.test(s)) return false;
  return /\b(yes|yeah|yep|yup|sure|i do|go|bye|goodbye|leave|leaving|hang up)\b/.test(s);
}

/** A question about how to bid ("Say mine?", "Do I shout mine?", "How do I bid?"). It gets the fixed rules line, never a
 *  model paraphrase: on P1b real calls the model answered rules questions with "shouting mine won't alter it" (G01),
 *  "buy at the current bid" (G05) and "the last price it displayed" (F01). A complaint ("I said mine!") is not one. */
export function isRulesQuestion(text: string): boolean {
  const w = norm(text.replace(/['’]/g, '')).split(' ').filter(Boolean);
  if (!w.length) return false;
  const s = ` ${w.join(' ')} `;
  const question = /\?/.test(text) || OPENERS.has(w[0]);
  const topic = /\b(mine|bid|bidding|buy|rule|rules)\b/.test(s) || /\bhow (do|does|can) (i|this|it|you)\b/.test(s) || /\bwhat do i (do|say)\b/.test(s);
  // "I said mine!" is a complaint, "How do I bid?" is not; "Can I buy it for less?" is a haggle (the model's job).
  const complaint = !OPENERS.has(w[0]) && /\bi (said|shouted|bid|called|did)\b/.test(s);
  const haggle = /\d/.test(text) || /\b(less|cheaper|lower|discount|deal|offer|knock|half|for (a|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred))\b/.test(s);
  return question && topic && !complaint && !haggle;
}
