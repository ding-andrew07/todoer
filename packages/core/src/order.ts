/**
 * Fractional index keys, compared as plain strings.
 * Appending and prepending step a fixed-width number, so long lists keep short keys;
 * only inserting between two adjacent keys makes a key longer.
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const WIDTH = 6;
const LIMIT = BASE ** WIDTH;
const FIRST = 'V';

/** A key strictly between a and b; null means no neighbour on that side. Throws RangeError when none exists. */
export function orderBetween(a: string | null, b: string | null): string {
  if (a === null && b === null) return FIRST;
  for (const key of [a, b]) {
    if (key !== null && !/^[0-9A-Za-z]*$/.test(key)) throw new RangeError(`Invalid order key: ${key}`);
  }
  if (a !== null && b !== null && a >= b) throw new RangeError(`No order between ${a} and ${b}`);

  const stepped = b === null ? step(a!, 1) : a === null ? step(b, -1) : null;
  if (stepped !== null) return stepped;

  const low = a ?? '';
  // Zeros at the end leave no room below: nothing sorts between "V" and "V0".
  if (b !== null && /^0*$/.test(b.startsWith(low) ? b.slice(low.length) : b)) {
    throw new RangeError(`No order between ${a} and ${b}`);
  }
  return midpoint(low, b);
}

function step(key: string, by: 1 | -1): string | null {
  let n = 0;
  for (const ch of key.slice(0, WIDTH).padEnd(WIDTH, '0')) n = n * BASE + DIGITS.indexOf(ch);
  n += by;
  // Keys never end in "0", so there is always room directly below them.
  if (n % BASE === 0) n += by;
  if (n <= 0 || n >= LIMIT) return null;
  let out = '';
  for (let i = 0; i < WIDTH; i++) {
    out = DIGITS.charAt(n % BASE) + out;
    n = Math.floor(n / BASE);
  }
  return out;
}

function midpoint(a: string, b: string | null): string {
  let out = '';
  let high = b;
  for (let i = 0; ; i++) {
    const lo = i < a.length ? DIGITS.indexOf(a.charAt(i)) : 0;
    const hi = high === null ? BASE : DIGITS.indexOf(high.charAt(i));
    if (hi === lo) {
      out += DIGITS.charAt(lo);
    } else if (hi - lo > 1) {
      return out + DIGITS.charAt(Math.floor((lo + hi) / 2));
    } else if (high !== null && high.length > i + 1) {
      return out + DIGITS.charAt(hi);
    } else {
      out += DIGITS.charAt(lo);
      high = null;
    }
  }
}
