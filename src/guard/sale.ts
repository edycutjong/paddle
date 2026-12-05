// The sale guard: only code sells. A model sentence that announces or confirms a sale ("Sold to you", "It's yours",
// "Congratulations", "You've won") would put a hammer in the caller's ear that no round recorded, so it is rejected
// and the intent's template speaks instead. Rules explanations ("press any key to buy") stay allowed.
const SALE = /\b(sold|congratulations|congrats|winner|accepted)\b|\byou(?:'ve| have)? won\b|\byou win\b|\b(?:it'?s|it is|all) yours\b|\b(?:it'?s a|you have a|you've got a) deal\b/i;

export function checkSaleWords(sentence: string): { ok: boolean; hit?: string } {
  const m = sentence.replace(/[’]/g, "'").match(SALE);
  return m ? { ok: false, hit: m[0].toLowerCase() } : { ok: true };
}
