import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { formatDate, formatDateTime, formatRsd, paymentLabel, parseRsdInput, plural, pluralForm } from './index.js';

const each = (rows: unknown[][], name: string, fn: (...a: any[]) => void) => rows.forEach((r) => it(`${name} ${JSON.stringify(r)}`, () => fn(...r)));
const v = JSON.parse(readFileSync(new URL('../vectors/format-v1.json', import.meta.url), 'utf8'));

describe('shared vectors', () => {
  each(v.formatRsd.map((c: any) => [c.minor, c.symbol, c.output]), 'formatRsd', (minor, symbol, output) => {
    expect(formatRsd(minor, { symbol })).toBe(output);
  });
  it('formatRsd refuses a fractional or unsafe amount and any symbol but din. or RSD', () => {
    for (const c of v.formatRsdRefuses) expect(() => formatRsd(c.minor, { symbol: c.symbol ?? 'RSD' })).toThrow();
    expect(() => (formatRsd as any)(100)).toThrow(TypeError); // no default symbol
    expect(() => (formatRsd as any)(100, {})).toThrow(TypeError);
  });
  each(v.parseRsdInput.map((c: any) => [c.input, c.output]), 'parseRsdInput', (input, output) => {
    expect(parseRsdInput(input)).toBe(output);
  });
  each(v.dates.map((c: any) => [c.iso, c.date, c.dateTime]), 'date', (iso, date, dateTime) => {
    expect(formatDate(iso)).toBe(date);
    expect(formatDateTime(iso)).toBe(dateTime);
    expect(formatDate(new Date(iso))).toBe(date);
    expect(formatDate(Date.parse(iso))).toBe(date);
  });
  each(v.plurals.map((c: any) => [c.n, c.form]), 'plural', (n, form) => expect(pluralForm(n)).toBe(form));
  it.each(v.paymentLabels.map((c: any) => [c.method, c.label]) as Array<[string, string | null]>)('payment %j', (m: string, label: string | null) => expect(paymentLabel(m)).toBe(label));
  it('has both accepted and refused parse inputs, and every plural form', () => {
    expect(v.parseRsdInput.some((c: any) => c.output === null)).toBe(true);
    expect(v.parseRsdInput.some((c: any) => c.output !== null)).toBe(true);
    expect(new Set(v.plurals.map((c: any) => c.form)).size).toBe(3);
  });
});

describe('beyond the vectors', () => {
  it('parse is the inverse of format for every amount (both symbols)', () => {
    for (const minor of [0, 1, 99, 100, 12345, 123456789, 9007199254740991, -1, -123450, -9007199254740991]) {
      for (const symbol of ['din.', 'RSD'] as const) expect(parseRsdInput(formatRsd(minor, { symbol }))).toBe(minor);
    }
  });
  it('refuses dates it would read differently per host or era', () => {
    for (const bad of v.datesRefused) {
      const kind = typeof bad === 'string' || typeof bad === 'number' ? RangeError : TypeError;
      expect(() => formatDate(bad)).toThrow(kind);
      expect(() => formatDateTime(bad)).toThrow(kind);
    }
    expect(formatDate('2026-11-03T10:00:00+01:00')).toBe('03.11.2026.');
    expect(formatDate('2026-11-03T23:30:00-05:00')).toBe('04.11.2026.');
  });
  it('NaN and Invalid Date throw RangeError, other types TypeError', () => {
    expect(() => formatDate(NaN)).toThrow('invalid date');
    expect(() => formatDate(new Date('x'))).toThrow('invalid date');
    expect(() => formatDate(null as never)).toThrow(TypeError);
    expect(() => formatDate({} as never)).toThrow(TypeError);
  });
  it('the Intl formatter is built on first use and then reused', async () => {
    const real = Intl.DateTimeFormat;
    let built = 0;
    (Intl as any).DateTimeFormat = function (...a: unknown[]) { built++; return new (real as any)(...a); };
    try {
      vi.resetModules();
      const fresh = await import('./index.js');
      expect(built).toBe(0); // importing builds nothing
      fresh.formatDate(0); fresh.formatDate(1e12); fresh.formatDateTime(2e12);
      expect(built).toBe(1);
    } finally { (Intl as any).DateTimeFormat = real; }
  });
  it('-0 formats as zero', () => {
    expect(formatRsd(-0, { symbol: 'din.' })).toBe('0,00\u00a0din.');
    expect(parseRsdInput('-0')).toBe(0);
    expect(Object.is(parseRsdInput('-0,00'), 0)).toBe(true);
  });
  it('property: parse(format(x)) = x for 5000 pseudo-random amounts', () => {
    let a = 20261222;
    const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    for (let i = 0; i < 5000; i++) {
      const digits = 1 + Math.floor(rnd() * 15);
      const minor = Math.floor(rnd() * 10 ** digits) * (rnd() < 0.3 ? -1 : 1);
      const symbol = rnd() < 0.5 ? 'din.' : 'RSD';
      expect(parseRsdInput(formatRsd(minor, { symbol }))).toBe(minor === 0 ? 0 : minor);
    }
  });
  it('a runtime without tz data still imports; amounts work, only dates throw', async () => {
    const real = Intl.DateTimeFormat;
    (Intl as any).DateTimeFormat = function () { throw new RangeError('no tz data'); };
    try {
      vi.resetModules();
      const fresh = await import('./index.js');
      expect(fresh.formatRsd(100, { symbol: 'RSD' })).toBe('1,00\u00a0RSD');
      expect(fresh.parseRsdInput('1,00')).toBe(100);
      expect(() => fresh.formatDate(0)).toThrow(RangeError);
    } finally { (Intl as any).DateTimeFormat = real; }
  });
  it('lowercase t and z are accepted (RFC 3339 allows them)', () => {
    expect(formatDate('2026-11-03t10:00:00z')).toBe('03.11.2026.');
    expect(formatDateTime('2026-11-03t13:05:00z')).toBe('03.11.2026. 14:05');
  });
  it('accepts offsets without a colon, fractions of a second and no seconds', () => {
    expect(formatDateTime('2026-11-03T14:05:00+0100')).toBe('03.11.2026. 14:05');
    expect(formatDateTime('2026-11-03T14:05:00.123456+01:00')).toBe('03.11.2026. 14:05');
    expect(formatDateTime('2026-11-03T13:05Z')).toBe('03.11.2026. 14:05');
    expect(formatDateTime('2024-02-29T10:00:00Z')).toBe('29.02.2024. 11:00');
  });
  it('refuses BCE and far dates given as Date or epoch ms (Intl would print -2025 as 2026)', () => {
    for (const ms of [Date.UTC(-2025, 5, 1), Date.UTC(0, 0, 1) - 1e13, -1e15, 1e15, Date.UTC(1899, 11, 31, 22, 59, 59), Date.UTC(2999, 11, 31, 23)]) {
      expect(() => formatDate(ms)).toThrow(RangeError);
      expect(() => formatDateTime(new Date(ms))).toThrow(RangeError);
    }
    expect(() => formatDate(Date.UTC(1899, 11, 31, 23) - 1)).toThrow(RangeError);
    expect(formatDate(Date.UTC(1899, 11, 31, 23))).toBe('01.01.1900.');
    expect(formatDate(Date.UTC(2999, 11, 31, 22, 59, 59))).toBe('31.12.2999.');
  });
  it('the year range is the Belgrade year', () => {
    expect(formatDate('1900-01-01T00:00:00Z')).toBe('01.01.1900.');
    expect(formatDate('1899-12-31T23:00:00Z')).toBe('01.01.1900.');
    expect(() => formatDate('1899-12-31T22:59:59Z')).toThrow(RangeError);
    expect(formatDate('2999-12-31T22:59:59Z')).toBe('31.12.2999.');
    expect(() => formatDate('2999-12-31T23:00:00Z')).toThrow(RangeError);
  });
  it('an invalid date throws', () => {
    expect(() => formatDate('nope')).toThrow(RangeError);
    expect(() => formatDateTime(NaN)).toThrow(RangeError);
  });
  it('plural picks the form', () => {
    expect(plural(1, ['noć', 'noći', 'noći'])).toBe('noć');
    expect(plural(3, ['dan', 'dana', 'dana'])).toBe('dana');
    expect(plural(12, ['sat', 'sata', 'sati'])).toBe('sati');
    expect(plural(2, ['sat', 'sata', 'sati'])).toBe('sata');
  });
  it('non-strings do not parse', () => {
    for (const bad of [null, undefined, 12, ['1']]) expect(parseRsdInput(bad as never)).toBeNull();
  });
});
