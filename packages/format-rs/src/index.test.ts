import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
    for (const bad of v.datesRefused) expect(() => formatDate(bad)).toThrow();
    for (const bad of v.datesRefused) expect(() => formatDateTime(bad)).toThrow();
    expect(formatDate('2026-11-03T10:00:00+01:00')).toBe('03.11.2026.');
    expect(formatDate('2026-11-03T23:30:00-05:00')).toBe('04.11.2026.');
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
