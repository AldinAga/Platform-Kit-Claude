import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bankAccountDigits, formatBankAccount, hasBankAccountShape, hasMbShape, isValidBankAccount, isValidJmbg, isValidPib, JMBG_MASK_CHAR, jmbgFault, maskJmbg } from './index.js';

const vectors = JSON.parse(readFileSync(new URL('../vectors/legal-ids-v1.json', import.meta.url), 'utf8')) as {
  pib: Array<{ input: string; valid: boolean }>;
  jmbg: Array<{ input: string; valid: boolean; fault: 'format' | 'date' | 'check_digit' | null }>;
  mbShape: Array<{ input: string; valid: boolean }>;
  bankAccount: Array<{ input: string; valid: boolean; shape: boolean }>;
  formatBankAccount: Array<{ input: string; output: string | null }>;
  mask: Array<{ input: string; output: string }>;
  maskThrows: string[];
};

describe('shared vectors', () => {
  it('has both valid and invalid cases in every group (a vector file of one kind proves nothing)', () => {
    for (const g of [vectors.pib, vectors.jmbg, vectors.mbShape, vectors.bankAccount]) {
      expect(g.some((c) => c.valid)).toBe(true);
      expect(g.some((c) => !c.valid)).toBe(true);
    }
  });
  it.each(vectors.pib.map((c) => [c.input, c.valid] as const))('PIB %j -> %s', (input, valid) => expect(isValidPib(input)).toBe(valid));
  it.each(vectors.jmbg.map((c) => [c.input, c.valid, c.fault] as const))('JMBG %j -> %s (%s)', (input, valid, fault) => {
    expect(isValidJmbg(input)).toBe(valid);
    expect(jmbgFault(input)).toBe(fault);
  });
  it.each(vectors.mbShape.map((c) => [c.input, c.valid] as const))('MB shape %j -> %s', (input, valid) => expect(hasMbShape(input)).toBe(valid));
  it.each(vectors.bankAccount.map((c) => [c.input, c.valid, c.shape] as const))('account %j -> valid %s, shape %s', (input, valid, shape) => {
    expect(isValidBankAccount(input)).toBe(valid);
    expect(hasBankAccountShape(input)).toBe(shape);
  });
  it('formatBankAccount puts the dashes back', () => {
    for (const c of vectors.formatBankAccount) expect(formatBankAccount(c.input)).toBe(c.output);
    expect(bankAccountDigits('160-1-73')).toBe('160000000000000173');
  });
  it('mask', () => {
    for (const c of vectors.mask) expect(maskJmbg(c.input)).toBe(c.output);
    for (const bad of vectors.maskThrows) expect(() => maskJmbg(bad)).toThrow(TypeError);
    expect(JMBG_MASK_CHAR).toBe('•');
  });
});

describe('beyond the vectors', () => {
  it('PIB: every single-digit change of a valid PIB is refused (MOD 11,10 detects them all)', () => {
    for (const pib of ['100002887', '104052135', '100001378', '101670560']) {
      for (let i = 0; i < 9; i++) {
        for (let d = 0; d <= 9; d++) {
          if (String(d) === pib[i]) continue;
          expect(isValidPib(pib.slice(0, i) + d + pib.slice(i + 1))).toBe(false);
        }
      }
    }
  });
  it('PIB: exactly one of ten check digits is accepted for any eight digits', () => {
    for (const first of ['10000000', '00000000', '99999999', '12345678', '40000001']) {
      const ok = [...Array(10).keys()].filter((d) => isValidPib(first + d));
      expect(ok).toHaveLength(1);
    }
  });
  it('JMBG: at most one check digit fits twelve digits, and a date fault outranks a check digit fault', () => {
    for (const first of ['010199071000', '290299250000', '310299071000']) {
      const ok = [...Array(10).keys()].filter((d) => isValidJmbg(first + d));
      expect(ok.length).toBeLessThanOrEqual(1);
    }
    expect(jmbgFault('3102990710009')).toBe('date');
  });
  it('non-string input is refused instead of throwing or coercing', () => {
    for (const bad of [null, undefined, 123456789, ['100002887'], { toString: () => '100002887' }]) {
      expect(isValidPib(bad as never)).toBe(false);
      expect(isValidJmbg(bad as never)).toBe(false);
      expect(hasMbShape(bad as never)).toBe(false);
      expect(isValidBankAccount(bad as never)).toBe(false);
      expect(jmbgFault(bad as never)).toBe("format");
    }
    expect(() => maskJmbg(undefined as never)).toThrow(TypeError);
  });
});

describe('JMBG check digit against an independent computation', () => {
  // weights written as a table, remainder rule written out: not the code's expression
  const W = [7, 6, 5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const check = (first12: string) => {
    const rest = [...first12].reduce((a, ch, i) => a + Number(ch) * W[i], 0) % 11;
    const k = rest === 0 ? 11 : 11 - rest; // 11 and 10 both mean digit 0
    return k > 9 ? 0 : k;
  };
  it('2000 pseudo-random real-date prefixes get exactly the check digit the table gives', () => {
    let a = 12345; // mulberry32: 32-bit integer arithmetic only, no product beyond 2^53
    const rnd = (n: number) => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) % n);
    };
    const pad = (n: number, w: number) => String(n).padStart(w, '0');
    for (let i = 0; i < 2000; i++) {
      const prefix = pad(1 + rnd(28), 2) + pad(1 + rnd(12), 2) + pad(rnd(1000), 3) + pad(rnd(100000), 5);
      const c = check(prefix);
      expect(isValidJmbg(prefix + c)).toBe(true);
      expect(isValidJmbg(prefix + ((c + 1) % 10))).toBe(false);
    }
  });
});

describe('rules that are pinned on purpose', () => {
  it('JMBG remainder 1 (check digit 10) is accepted as 0: an unconfirmed rule, see jmbgFault', () => {
    // 0101990710300: the first twelve digits give 11 - (sum mod 11) = 10
    expect(jmbgFault('0101990710300')).toBeNull();
    expect(isValidJmbg('0101990710300')).toBe(true);
  });
  it('bank account: the control number is checked, not only the shape', () => {
    expect(hasBankAccountShape('160-0000000123456-99')).toBe(true);
    expect(isValidBankAccount('160-0000000123456-99')).toBe(false);
    expect(isValidBankAccount('160-0000000123456-54')).toBe(true);
    // padding the middle part with zeros does not change the account
    expect(isValidBankAccount('160-123456-54')).toBe(true);
  });
  it('a character that is neither a digit nor ignored by length is refused by the pattern', () => {
    expect(isValidPib('10000288 ')).toBe(false); // nine characters, a space last
    expect(isValidPib('+10000288')).toBe(false);
    expect(hasMbShape('0703654 ')).toBe(false);
  });
});

