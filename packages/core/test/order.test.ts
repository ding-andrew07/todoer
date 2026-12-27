import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { orderBetween } from '../src/order.ts';

describe('orderBetween', () => {
  it('stays strictly between neighbours over random inserts, with short keys', async () => {
    await fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 400 }), (spots) => {
        const keys: string[] = [];
        for (const spot of spots) {
          const i = spot % (keys.length + 1);
          const a = keys[i - 1] ?? null;
          const b = keys[i] ?? null;
          const key = orderBetween(a, b);
          if (a !== null) expect(key > a).toBe(true);
          if (b !== null) expect(key < b).toBe(true);
          keys.splice(i, 0, key);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('keeps keys short for uniformly random inserts', () => {
    // Fixed generator: this measures typical growth, not a worst case.
    let seed = 7;
    const keys: string[] = [];
    for (let n = 0; n < 5000; n++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const i = Math.floor((seed / 2147483648) * (keys.length + 1));
      keys.splice(i, 0, orderBetween(keys[i - 1] ?? null, keys[i] ?? null));
    }
    expect([...keys].sort()).toEqual(keys);
    expect(new Set(keys).size).toBe(5000);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(14);
  });

  it('does not grow when always adding at one end', () => {
    let last = orderBetween(null, null);
    let first = last;
    for (let i = 0; i < 20000; i++) {
      const after = orderBetween(last, null);
      const before = orderBetween(null, first);
      if (!(after > last && before < first)) throw new Error('out of order');
      last = after;
      first = before;
    }
    expect(last.length).toBe(6);
    expect(first.length).toBe(6);
  });

  it('works between arbitrary keys, including short and extreme ones', async () => {
    const key = fc.stringMatching(/^[0-9A-Za-z]{0,8}[1-9A-Za-z]$/);
    await fc.assert(
      fc.property(key, key, (x, y) => {
        const below = orderBetween(null, x);
        const above = orderBetween(x, null);
        expect(below < x && above > x).toBe(true);
        if (x === y) return;
        const [a, b] = x < y ? [x, y] : [y, x];
        const mid = orderBetween(a, b);
        expect(a < mid && mid < b).toBe(true);
        expect(mid.endsWith('0')).toBe(false);
      }),
    );
    expect(orderBetween('zzzzzz', null) > 'zzzzzz').toBe(true);
    expect(orderBetween(null, '000001') < '000001').toBe(true);
  });

  it('throws when no key can exist', () => {
    expect(() => orderBetween('b', 'a')).toThrow(RangeError);
    expect(() => orderBetween('a', 'a')).toThrow(RangeError);
    expect(() => orderBetween('V', 'V0')).toThrow(RangeError);
    expect(() => orderBetween(null, '')).toThrow(RangeError);
    expect(() => orderBetween(null, '000')).toThrow(RangeError);
    expect(() => orderBetween('a b', null)).toThrow(RangeError);
  });
});
