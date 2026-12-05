// Prices are spelled by CODE, never by a language model. This is the exact spelling measured in the P0c kill test
// ("Now at one eighty, who will take it?"), so the heard-price resolver aligns against words the TTS really spoke.

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function under100(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
}

/** 0..999 → auction spelling: 300 → "three hundred", 180 → "one eighty", 205 → "two hundred five",
 *  110 → "one hundred ten" (identical to the P0c spike's spelling). */
export function priceWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new RangeError(`price out of range: ${n}`);
  if (n < 100) return under100(n);
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (r === 0) return `${ONES[h]} hundred`;
  if (r < 20) return `${ONES[h]} hundred ${ONES[r]}`;
  return `${ONES[h]} ${under100(r)}`;
}

/** The measured clock template. */
export function clockPhrase(price: number): string {
  return `Now at ${priceWords(price)}, who will take it? `;
}

/** Lower-case, punctuation stripped, whitespace collapsed — the form used for alignment. */
export function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Paddle numbers 100..999 the way a saleroom says them: 214 → "two fourteen", 205 → "two oh five", 300 → "three hundred". */
export function paddleWords(n: number): string {
  if (!Number.isInteger(n) || n < 100 || n > 999) return priceWords(Math.max(0, Math.min(999, Math.trunc(n))));
  const h = Math.floor(n / 100), r = n % 100;
  if (r === 0) return `${ONES[h]} hundred`;
  return `${ONES[h]} ${r < 10 ? 'oh ' + ONES[r] : under100(r)}`;
}
