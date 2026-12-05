// The heard-price resolver: which price had the caller FULLY heard when they cut the auctioneer off?
// Pure function over (what the server sent this round, what ConversationRelay says was spoken until the interrupt).
//
// Rule A2: the heard price is the last phrase whose price words are all inside the aligned prefix.
// Tie: if the prefix ends INSIDE the next phrase's price words (at least one spoken, not all), the caller gets that
// next, lower price and the auctioneer says so ("ties go to the bidder"), flagged ambiguous.
// A trailing partial word ("one-eigh") is aligned but INCOMPLETE: it can start a price, never complete one.
//
// P1a measured that with one phrase sent at a time, `utteranceUntilInterrupt` holds the CURRENT talk cycle only
// ("Now at three twenty, who will take it"), while backlogged sends (P0c) reported queued phrases together. So the
// utterance is aligned as a prefix of the sent text starting at a phrase boundary, latest boundary first; every phrase
// before that boundary has already been reported played (tokensPlayed gating), so it counts as fully heard.
import { norm, priceWords } from './words.ts';

export interface SentPhrase { seq: number; price: number | null; text: string; t?: number }

export type Rule = 'A2' | 'A2+tie' | 'unaligned';

export interface Heard {
  /** null = no price had been spoken in this round yet. */
  price: number | null;
  rule: Rule;
  ambiguous: boolean;
  /** seq of the phrase whose price was taken (null when price is null). */
  matchedSeq: number | null;
  /** seq of the phrase the utterance was aligned from (the current talk cycle). */
  alignedFrom: number | null;
  /** Number of utterance words aligned, and whether the last one was a partial word. */
  alignedWords: number;
  partialLast: boolean;
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

/** Utterance normal form: lower case, '$480,000' → words, hyphens and punctuation → spaces. Prices < 1000 only; a
 *  larger digit run is spelled digit by digit (it can never match a sent price, which is the point). */
export function normUtterance(s: string): string[] {
  const t = s.toLowerCase().replace(/\$/g, ' ').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const withWords = t.replace(/\d+/g, m => {
    const n = Number(m);
    return ' ' + (n <= 999 ? priceWords(n) : m.split('').map(c => ONES[Number(c)]).join(' ')) + ' ';
  });
  const w = norm(withWords);
  return w ? w.split(' ') : [];
}

interface PW { words: string[]; priceStart: number; priceEnd: number } // [priceStart, priceEnd) word indexes

function phraseWords(p: SentPhrase): PW {
  const words = norm(p.text).split(' ').filter(Boolean);
  if (p.price === null) return { words, priceStart: -1, priceEnd: -1 };
  const pw = priceWords(p.price).split(' ');
  for (let i = 0; i + pw.length <= words.length; i++) {
    if (pw.every((w, j) => words[i + j] === w)) return { words, priceStart: i, priceEnd: i + pw.length };
  }
  throw new Error(`price words "${pw.join(' ')}" not found in phrase "${p.text}"`);
}

/** Align utterance words as a prefix of `flat`; the last utterance word may be a ≥2-letter unique prefix (partial).
 *  Returns the number of aligned words and whether the last was partial, or null if it does not align. */
function alignPrefix(utt: string[], flat: string[]): { n: number; partial: boolean } | null {
  if (utt.length > flat.length) return null;
  for (let i = 0; i < utt.length; i++) {
    if (utt[i] === flat[i]) continue;
    const last = i === utt.length - 1;
    if (last && utt[i].length >= 2 && flat[i].startsWith(utt[i])) return { n: utt.length, partial: true };
    return null;
  }
  return { n: utt.length, partial: false };
}

/**
 * @param sent the phrases sent in THIS round, in order (clock phrases carry their price; intro, answers, recovery
 *   lines carry null). Reset at each lot intro.
 * @param utterance ConversationRelay's `utteranceUntilInterrupt`.
 */
export function resolve(sent: SentPhrase[], utterance: string): Heard {
  const utt = normUtterance(utterance);
  const pws = sent.map(phraseWords);
  for (let start = sent.length - 1; start >= 0; start--) {
    const flat: { w: string; ph: number; idx: number }[] = [];
    for (let p = start; p < sent.length; p++) pws[p].words.forEach((w, idx) => flat.push({ w, ph: p, idx }));
    const a = alignPrefix(utt, flat.map(f => f.w));
    if (!a) continue;
    return decide(sent, pws, start, flat, a.n, a.partial);
  }
  // Nothing aligned (an STT/TTS text mismatch): fall back to the last price before the latest phrase, flagged.
  const prior = lastPriced(sent, sent.length - 1);
  return { price: prior?.price ?? null, rule: 'unaligned', ambiguous: true, matchedSeq: prior?.seq ?? null,
    alignedFrom: null, alignedWords: 0, partialLast: false };
}

function lastPriced(sent: SentPhrase[], beforeIdx: number): SentPhrase | null {
  for (let i = beforeIdx - 1; i >= 0; i--) if (sent[i].price !== null) return sent[i];
  return null;
}

function decide(sent: SentPhrase[], pws: PW[], start: number, flat: { w: string; ph: number; idx: number }[],
  n: number, partial: boolean): Heard {
  // Fully heard words: the first n, minus a trailing partial one.
  const full = partial ? n - 1 : n;
  let best: SentPhrase | null = lastPriced(sent, start);
  let tie: SentPhrase | null = null;
  for (let p = start; p < sent.length; p++) {
    const pw = pws[p];
    if (sent[p].price === null) continue;
    // Words of this phrase that are fully heard / at least begun.
    const firstFlat = flat.findIndex(f => f.ph === p);
    const heardInPhrase = Math.max(0, Math.min(full - firstFlat, pw.words.length));
    const begunInPhrase = Math.max(0, Math.min(n - firstFlat, pw.words.length));
    if (heardInPhrase >= pw.priceEnd) { best = sent[p]; tie = null; continue; }
    if (begunInPhrase > pw.priceStart) tie = sent[p]; // ≥1 price word begun, not all fully heard
    break;
  }
  const base = { alignedFrom: sent[start].seq, alignedWords: n, partialLast: partial };
  // A half-spoken "Still at X" after X was already heard is no tie: the price is the same either way.
  if (tie && tie.price !== best?.price) return { price: tie.price, rule: 'A2+tie', ambiguous: true, matchedSeq: tie.seq, ...base };
  return { price: best?.price ?? null, rule: 'A2', ambiguous: false, matchedSeq: best?.seq ?? null, ...base };
}

/** The `no-interrupt` rule (a keypad press or a gap bid with no `interrupt` within 300 ms): the last phrase whose
 *  PRICE words are confirmed played, never the in-flight phrase by default. A phrase counts as played when CR's
 *  tokensPlayed confirmed it, or when its expected price-word end (send + first-audio latency + price-word end offset,
 *  both measured in P1a) is before the bid's onset. */
export interface PlayTiming { firstAudioMs: number; priceEndMs: number }
/** Caller-favourable bounds from P1a (evidence/p1a/probe1/p1a-summary.json): the EARLIEST send → agentSpeaking:on
 *  (196 ms, n=39; p50 216) and the 10th percentile of audio onset → price's last word (600 ms, Whisper, n=33; p50 800,
 *  range 560–1110). A price counts as heard as soon as it plausibly could have finished, so on a falling clock the
 *  timing rule errs toward the lower price: ties go to the bidder. (The medians billed the previous, higher rung to a
 *  bid made after a fast price had ended.) */
export const P1A_TIMING: PlayTiming = { firstAudioMs: 196, priceEndMs: 600 };

export function noInterruptPrice(sent: (SentPhrase & { t: number; played?: boolean })[], onset: number,
  timing: PlayTiming = P1A_TIMING): { price: number | null; seq: number | null; by: 'tokensPlayed' | 'timing' | 'none' } {
  for (let i = sent.length - 1; i >= 0; i--) {
    const s = sent[i];
    if (s.price === null) continue;
    if (s.played) return { price: s.price, seq: s.seq, by: 'tokensPlayed' };
    if (s.t + timing.firstAudioMs + timing.priceEndMs <= onset) return { price: s.price, seq: s.seq, by: 'timing' };
  }
  return { price: null, seq: null, by: 'none' };
}
