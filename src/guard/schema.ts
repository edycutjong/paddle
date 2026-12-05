// Output-shape guard for the auctioneer's lines: known intent, known slot names, sentence and word limits.
export const INTENTS = ['question', 'haggle', 'dispute', 'chatter', 'leave', 'unclear'] as const;
export type Intent = typeof INTENTS[number];
export const isIntent = (s: string): s is Intent => (INTENTS as readonly string[]).includes(s);

export const SLOTS = ['title', 'maker', 'date', 'place', 'medium', 'credit', 'estimate', 'paddle', 'record'] as const;
export type Slot = typeof SLOTS[number];

export interface Limits { sentences: number; words: number }
/** Lot intro colour: 1 sentence, ≤25 words (P1b real call A: a 2-sentence, 40-word colour line played 12.8 s and
 *  pushed the clock behind the caller's ear; the spec's ≤2/≤40 is tightened). While a clock is frozen: ≤1 sentence, ≤20 words (a one-second question
 *  never buys fifteen seconds of patter). */
export const INTRO_LIMITS: Limits = { sentences: 1, words: 25 };
export const FROZEN_LIMITS: Limits = { sentences: 1, words: 20 };

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** Slot names used in a sentence that are not known, or known but empty for this lot. */
export function badSlots(sentence: string, values: Partial<Record<Slot, string>>): string[] {
  const used = [...sentence.matchAll(/\{([a-zA-Z_]+)\}/g)].map(m => m[1]);
  return used.filter(s => !(SLOTS as readonly string[]).includes(s) || !values[s as Slot]);
}

export function fillSlots(sentence: string, values: Partial<Record<Slot, string>>): string {
  return sentence.replace(/\{([a-z]+)\}/g, (_, s: string) => values[s as Slot] ?? '');
}

/** Split streamed text into complete sentences; returns [complete sentences, remainder]. A sentence ends at
 *  . ! or ? followed by whitespace; with `final`, whatever is left is the last sentence. */
export function takeSentences(buf: string, final = false): [string[], string] {
  const out: string[] = [];
  let rest = buf;
  for (let m = rest.match(/[.!?]+["”']?\s+/); m && m.index !== undefined; m = rest.match(/[.!?]+["”']?\s+/)) {
    const s = rest.slice(0, m.index + m[0].length).trim();
    if (s) out.push(s);
    rest = rest.slice(m.index + m[0].length);
  }
  if (final && rest.trim()) { out.push(rest.trim()); rest = ''; }
  return [out, rest];
}
