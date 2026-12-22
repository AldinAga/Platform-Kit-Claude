import { describe, it, expect } from 'vitest';
import {
  fromMinor,
  fromMajor,
  zero,
  add,
  subtract,
  multiply,
  divide,
  distribute,
  allocate,
  abs,
  roundHalfAwayFromZero,
  mulDivRound,
  roundToMinor,
  negate,
  equals,
  compare,
  isLessThan,
  isGreaterThan,
  isZero,
  isPositive,
  isNegative,
  max,
  min,
  toMajor,
  toMinor,
  round,
  MoneyError,
} from './money.js';

// This is financial arithmetic for a POS system. CLAUDE.md is explicit:
// "Money is integer minor units. Never floats." These tests lock down the
// invariants that make that rule safe to rely on elsewhere in the codebase.

describe('fromMinor / fromMajor', () => {
  it('creates money from integer minor units', () => {
    const m = fromMinor(1999, 'EUR');
    expect(m.amount_minor).toBe(1999);
    expect(m.currency_code).toBe('EUR');
  });

  it('rejects non-integer minor amounts', () => {
    expect(() => fromMinor(19.99, 'EUR')).toThrow(MoneyError);
  });

  it('rejects non-finite amounts', () => {
    expect(() => fromMinor(Infinity, 'EUR')).toThrow(MoneyError);
    expect(() => fromMinor(NaN, 'EUR')).toThrow(MoneyError);
  });

  it('rejects amounts outside the safe integer range', () => {
    expect(() => fromMinor(Number.MAX_SAFE_INTEGER + 10, 'EUR')).toThrow(MoneyError);
  });

  it('converts major units to minor units by rounding', () => {
    expect(fromMajor(19.99, 'EUR').amount_minor).toBe(1999);
    // 10.005 EUR -> floating point noise means * 100 is 1000.4999...; Math.round handles it.
    expect(fromMajor(10.005, 'EUR').amount_minor).toBe(1001);
  });

  it('zero() produces a zero-amount Money in the given currency', () => {
    const z = zero('USD');
    expect(z.amount_minor).toBe(0);
    expect(z.currency_code).toBe('USD');
  });
});

describe('arithmetic', () => {
  it('adds same-currency amounts', () => {
    const result = add(fromMinor(1000, 'EUR'), fromMinor(250, 'EUR'));
    expect(result.amount_minor).toBe(1250);
  });

  it('throws on currency mismatch for add', () => {
    expect(() => add(fromMinor(100, 'EUR'), fromMinor(100, 'USD'))).toThrow(MoneyError);
  });

  it('subtracts same-currency amounts, allowing negative results', () => {
    const result = subtract(fromMinor(500, 'EUR'), fromMinor(700, 'EUR'));
    expect(result.amount_minor).toBe(-200);
  });

  it('multiplies and rounds to the nearest minor unit', () => {
    // 333 * 1.5 = 499.5 -> rounds to 500 (round-half-up via Math.round)
    expect(multiply(fromMinor(333, 'EUR'), 1.5).amount_minor).toBe(500);
  });

  it('divides and rounds to the nearest minor unit', () => {
    expect(divide(fromMinor(1000, 'EUR'), 3).amount_minor).toBe(333);
  });

  it('throws MoneyError (not a raw error) on division by zero', () => {
    expect(() => divide(fromMinor(1000, 'EUR'), 0)).toThrow(MoneyError);
  });
});

describe('distribute', () => {
  it('splits an amount into N parts whose sum equals the original', () => {
    const parts = distribute(fromMinor(1000, 'EUR'), 3);
    expect(parts).toHaveLength(3);
    const total = parts.reduce((sum, p) => sum + p.amount_minor, 0);
    expect(total).toBe(1000);
    // 1000 / 3 = 333 remainder 1 -> first part gets the extra cent.
    expect(parts.map((p) => p.amount_minor)).toEqual([334, 333, 333]);
  });

  it('rejects zero or negative part counts', () => {
    expect(() => distribute(fromMinor(1000, 'EUR'), 0)).toThrow(MoneyError);
    expect(() => distribute(fromMinor(1000, 'EUR'), -1)).toThrow(MoneyError);
  });
});

describe('allocate', () => {
  it('splits an amount by ratio, sum equals the original (bill splitting)', () => {
    // A classic case that breaks naive division: 100 split 1/3, 1/3, 1/3.
    const parts = allocate(fromMinor(100, 'EUR'), [1, 1, 1]);
    expect(parts).toHaveLength(3);
    const total = parts.reduce((sum, p) => sum + p.amount_minor, 0);
    expect(total).toBe(100);
  });

  it('supports uneven ratios (e.g. 70/30 split)', () => {
    const parts = allocate(fromMinor(1000, 'EUR'), [70, 30]);
    const total = parts.reduce((sum, p) => sum + p.amount_minor, 0);
    expect(total).toBe(1000);
    expect(parts[0].amount_minor).toBe(700);
    expect(parts[1].amount_minor).toBe(300);
  });

  it('rejects empty ratio lists', () => {
    expect(() => allocate(fromMinor(1000, 'EUR'), [])).toThrow(MoneyError);
  });

  it('rejects non-positive total ratio', () => {
    expect(() => allocate(fromMinor(1000, 'EUR'), [0, 0])).toThrow(MoneyError);
  });
});

describe('abs / negate', () => {
  it('abs() returns a positive amount', () => {
    expect(abs(fromMinor(-500, 'EUR')).amount_minor).toBe(500);
    expect(abs(fromMinor(500, 'EUR')).amount_minor).toBe(500);
  });

  it('negate() flips the sign', () => {
    expect(negate(fromMinor(500, 'EUR')).amount_minor).toBe(-500);
    expect(negate(fromMinor(-500, 'EUR')).amount_minor).toBe(500);
  });
});

describe('comparisons', () => {
  it('equals() checks amount and currency', () => {
    expect(equals(fromMinor(100, 'EUR'), fromMinor(100, 'EUR'))).toBe(true);
    expect(equals(fromMinor(100, 'EUR'), fromMinor(100, 'USD'))).toBe(false);
    expect(equals(fromMinor(100, 'EUR'), fromMinor(200, 'EUR'))).toBe(false);
  });

  it('compare() and the derived predicates order money correctly', () => {
    const a = fromMinor(100, 'EUR');
    const b = fromMinor(200, 'EUR');
    expect(compare(a, b)).toBeLessThan(0);
    expect(compare(b, a)).toBeGreaterThan(0);
    expect(compare(a, a)).toBe(0);
    expect(isLessThan(a, b)).toBe(true);
    expect(isGreaterThan(b, a)).toBe(true);
  });

  it('isZero / isPositive / isNegative', () => {
    expect(isZero(fromMinor(0, 'EUR'))).toBe(true);
    expect(isPositive(fromMinor(1, 'EUR'))).toBe(true);
    expect(isNegative(fromMinor(-1, 'EUR'))).toBe(true);
    expect(isPositive(fromMinor(-1, 'EUR'))).toBe(false);
  });

  it('max / min pick the correct Money by amount', () => {
    const a = fromMinor(100, 'EUR');
    const b = fromMinor(200, 'EUR');
    expect(max(a, b)).toBe(b);
    expect(min(a, b)).toBe(a);
  });
});

describe('conversion', () => {
  it('toMajor divides by the currency multiplier', () => {
    expect(toMajor(fromMinor(1999, 'EUR'))).toBeCloseTo(19.99, 5);
  });

  it('toMinor returns the raw integer amount', () => {
    expect(toMinor(fromMinor(1999, 'EUR'))).toBe(1999);
  });
});

describe('round', () => {
  it('rounds "up" using ceiling', () => {
    expect(round(19.991, 'EUR', 'up').amount_minor).toBe(2000);
  });

  it('rounds "down" using floor', () => {
    expect(round(19.999, 'EUR', 'down').amount_minor).toBe(1999);
  });

  it('rounds "toward_zero" for negative amounts', () => {
    expect(round(-19.999, 'EUR', 'toward_zero').amount_minor).toBe(-1999);
  });

  it('rounds "away_from_zero" for negative amounts', () => {
    expect(round(-19.001, 'EUR', 'away_from_zero').amount_minor).toBe(-1901);
  });
});

describe('rounding is symmetric around zero (a storno cancels the original)', () => {
  const E = 'EUR' as const;
  const m = (x: number) => fromMinor(x, E);

  it('roundHalfAwayFromZero: halves go away from zero, never -0', () => {
    const table: Array<[number, number]> = [[0.5, 1], [-0.5, -1], [1.5, 2], [-1.5, -2], [2.5, 3], [-2.5, -3], [0.4, 0], [-0.4, 0], [-0.49, 0], [-0.51, -1], [7, 7], [-7, -7]];
    for (const [x, want] of table) expect(Object.is(roundHalfAwayFromZero(x), want)).toBe(true);
    expect(Object.is(roundHalfAwayFromZero(-0), 0)).toBe(true);
  });

  it('exact halves: 5 x 0.1, 1 x 0.5, 2 x 0.25 and their stornos cancel (old code: -0 / -2)', () => {
    for (const [minor, factor] of [[5, 0.1], [1, 0.5], [2, 0.25], [15, 0.1], [3, 0.5]] as const) {
      const a = multiply(m(minor), factor).amount_minor;
      const b = multiply(m(-minor), factor).amount_minor;
      expect(a).toBeGreaterThan(0);
      expect(a + b).toBe(0);
    }
    expect(multiply(m(5), 0.1).amount_minor).toBe(1);
    expect(multiply(m(-5), 0.1).amount_minor).toBe(-1);
  });

  it('VAT inside a gross amount (20/120): 3 minor is exactly 0.5, so +3 gives 1 and -3 gives -1', () => {
    expect(mulDivRound(m(3), 20, 120).amount_minor).toBe(1);
    expect(mulDivRound(m(-3), 20, 120).amount_minor).toBe(-1);
    for (let g = 0; g <= 5000; g++) {
      expect(mulDivRound(m(g), 20, 120).amount_minor + mulDivRound(m(-g), 20, 120).amount_minor).toBe(0);
    }
  });

  it('mulDivRound: integer arithmetic, half away from zero, signs of num and den', () => {
    const table: Array<[number, number, number, number]> = [
      [5, 1, 10, 1], [-5, 1, 10, -1], [5, -1, 10, -1], [-5, -1, 10, 1], [5, 1, -10, -1], [4, 1, 10, 0], [-4, 1, 10, 0],
      [1, 2000, 10000, 0], [3, 2000, 10000, 1], [100, 2000, 10000, 20], [7, 1, 2, 4], [-7, 1, 2, -4], [0, 5, 3, 0],
      [-5, -1, -10, -1], [-5, 1, -10, 1], [0, 0, -3, 0], [5, 0, -3, 0], [-3, 20, -120, 1],
    ];
    for (const [minor, n, d, want] of table) expect(Object.is(mulDivRound(m(minor), n, d).amount_minor, want)).toBe(true);
    expect(() => mulDivRound(m(1), 1, 0)).toThrow(MoneyError);
    expect(() => mulDivRound(m(1), 1.5, 2)).toThrow(/safe integers/);
    expect(() => mulDivRound(m(1), 2 ** 60, 1)).toThrow(/safe integers/); // an integer, but not a safe one
    expect(() => mulDivRound(m(1), 1, 2 ** 60)).toThrow(/safe integers/);
    expect(() => mulDivRound(m(Number.MAX_SAFE_INTEGER), 3, 1)).toThrow(MoneyError); // result beyond 2^53
    // the product 9007199254740991 x 5 = 45035996273704955 is beyond 2^53: a float gives ...952 and then 9007199254740990
    expect(mulDivRound(m(9007199254740991), 5, 5).amount_minor).toBe(9007199254740991);
    expect(mulDivRound(m(-9007199254740991), 5, 5).amount_minor).toBe(-9007199254740991);
  });

  it('divide: exact halves with divisors 2, 4, 5, 8, both signs', () => {
    for (const d of [2, 4, 5, 8]) {
      for (let x = 0; x <= 400; x++) {
        const a = divide(m(x), d).amount_minor;
        const b = divide(m(-x), d).amount_minor;
        expect(a + b).toBe(0);
        expect(a).toBe(Math.round(x / d));
      }
    }
    expect(divide(m(5), 2).amount_minor).toBe(3);
    expect(divide(m(-5), 2).amount_minor).toBe(-3);
    expect(divide(m(5), -2).amount_minor).toBe(-3); // old code: -2
    expect(divide(m(-5), -2).amount_minor).toBe(3);
  });

  it('negative factor and divisor change for negative halves (documented), positive results stay', () => {
    expect(multiply(m(5), -0.5).amount_minor).toBe(-3); // old code: -2
    expect(multiply(m(-5), -0.5).amount_minor).toBe(3);
    expect(multiply(m(5), 0.5).amount_minor).toBe(3);
  });

  it('non-negative inputs round exactly as Math.round did (old behaviour pinned)', () => {
    for (const x of [0, 0.5, 1.5, 2.5, 1.005, 0.125, 19.995, 1234567.891, 90071992547.405, 3.14159]) {
      expect(fromMajor(x, E).amount_minor).toBe(Math.round(x * 100));
      expect(roundToMinor(x, E)).toBe(Math.round(x * 100));
      expect(round(x, E, 'nearest').amount_minor).toBe(Math.round(x * 100));
    }
    for (const minor of [0, 1, 3, 5, 99, 1000, 123456789]) {
      for (const f of [0, 0.1, 0.2, 0.5, 0.25, 1, 1.5, 2.5, 1 / 3]) {
        expect(multiply(m(minor), f).amount_minor).toBe(Math.round(minor * f));
      }
    }
    expect(allocate(m(100), [1, 2, 3]).map((x) => x.amount_minor)).toEqual([17, 33, 50]);
  });

  it('no operation returns -0', () => {
    expect(Object.is(multiply(m(-1), 0.1).amount_minor, 0)).toBe(true);
    expect(Object.is(divide(m(-1), 4).amount_minor, 0)).toBe(true);
    expect(Object.is(fromMajor(-0.001, E).amount_minor, 0)).toBe(true);
    expect(Object.is(fromMinor(-0, E).amount_minor, 0)).toBe(true);
    expect(Object.is(roundToMinor(-0.001, E), 0)).toBe(true);
    expect(Object.is(round(-0.001, E, 'nearest').amount_minor, 0)).toBe(true);
    expect(Object.is(mulDivRound(m(-1), 1, 10).amount_minor, 0)).toBe(true);
    expect(distribute(m(-1), 3).map((x) => Object.is(x.amount_minor, -0)).includes(true)).toBe(false);
  });

  it('fromMajor, roundToMinor and round(nearest) are symmetric on halves', () => {
    expect(fromMajor(-0.125, E).amount_minor).toBe(-13);
    expect(fromMajor(0.125, E).amount_minor).toBe(13);
    expect(roundToMinor(-2.5 / 100, E)).toBe(-3);
    expect(round(-0.125, E, 'nearest').amount_minor).toBe(-13);
    expect(round(0.125, E, 'nearest').amount_minor).toBe(13);
  });

  it('distribute: the parts always sum to the input, also for negative (storno) amounts', () => {
    for (let parts = 1; parts <= 9; parts++) {
      for (let x = -60; x <= 60; x++) {
        const out = distribute(m(x), parts).map((p) => p.amount_minor);
        expect(out.reduce((a, b) => a + b, 0)).toBe(x);
        expect(Math.max(...out) - Math.min(...out)).toBeLessThanOrEqual(1);
      }
    }
    expect(distribute(m(-5), 2).map((p) => p.amount_minor)).toEqual([-3, -2]);
    expect(distribute(m(-1), 3).map((p) => p.amount_minor)).toEqual([-1, 0, 0]);
    expect(distribute(m(-4), 3).map((p) => p.amount_minor)).toEqual([-2, -1, -1]);
    expect(distribute(m(5), 2).map((p) => p.amount_minor)).toEqual([3, 2]); // positive unchanged
    // a storno distribution mirrors the original
    expect(distribute(m(-7), 3).map((p) => -p.amount_minor)).toEqual(distribute(m(7), 3).map((p) => p.amount_minor));
  });

  it('allocate keeps its sum for negative amounts and ratios', () => {
    for (const x of [-100, -5, -1, 5, 100]) {
      const out = allocate(m(x), [1, 1, 1]).map((p) => p.amount_minor);
      expect(out.reduce((a, b) => a + b, 0)).toBe(x);
    }
    expect(allocate(m(5), [1, 1]).map((p) => p.amount_minor)).toEqual([3, 2]);
    expect(allocate(m(-5), [1, 1]).map((p) => p.amount_minor)).toEqual([-3, -2]);
  });
});
