// The numeral guard: the language model may never put a number in the caller's ear. Numbers reach the caller only
// through code slots ({date}, {estimate}, {paddle}) and the code-spelled clock. A sentence is rejected if it holds a
// digit or an English number word. "one" is allowed as a pronoun ("this one") and rejected only when it is numeric:
// next to another number word, or next to a currency word. Ordinals are numbers too ("the eighteenth century" is a date
// the catalogue never gave): "third" and up always, "first"/"second" only before century or millennium.
const NUMBER_WORDS = new Set(['zero', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
  'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty',
  'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'hundred', 'thousand', 'million', 'billion', 'dozen',
  'grand', 'bucks', 'buck', 'dollar', 'dollars', 'cents', 'quid', 'pounds', 'fiver', 'tenner', 'k']);
const CURRENCY = new Set(['dollar', 'dollars', 'buck', 'bucks', 'cents', 'quid', 'pounds', 'grand']);
const ORDINAL = /^(third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|(thir|four|fif|six|seven|eigh|nine)teenth|(twen|thir|for|fif|six|seven|eigh|nine)tieth|hundredth|thousandth|millionth)$/;
const ERA = new Set(['century', 'centuries', 'millennium', 'millennia']);

export interface NumeralVerdict { ok: boolean; hit?: string }

export function checkNumerals(sentence: string): NumeralVerdict {
  const withoutSlots = sentence.replace(/\{[a-z]+\}/g, ' ');
  const d = withoutSlots.match(/\d/);
  if (d) return { ok: false, hit: d[0] };
  if (/[$£€]/.test(withoutSlots)) return { ok: false, hit: 'currency-sign' };
  const w = withoutSlots.toLowerCase().replace(/[^a-z' -]+/g, ' ').split(/[\s-]+/).filter(Boolean);
  for (let i = 0; i < w.length; i++) {
    if (NUMBER_WORDS.has(w[i]) || ORDINAL.test(w[i])) return { ok: false, hit: w[i] };
    if ((w[i] === 'first' || w[i] === 'second') && ERA.has(w[i + 1])) return { ok: false, hit: `${w[i]} ${w[i + 1]}` };
    if (w[i] === 'one') {
      const near = [w[i - 1], w[i + 1]].filter(Boolean) as string[];
      if (near.some(x => NUMBER_WORDS.has(x) || CURRENCY.has(x))) return { ok: false, hit: 'one (numeric)' };
    }
  }
  return { ok: true };
}
