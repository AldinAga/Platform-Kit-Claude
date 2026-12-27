import { describe, expect, it } from 'vitest';
import { parseUtc } from '../src/timestamp.js';

const BASE = Date.parse('2026-01-02T03:04:05.000Z');

describe('parseUtc fractional seconds', () => {
  it('accepts 0 to 9 digits and truncates to the millisecond', () => {
    expect(parseUtc('2026-01-02T03:04:05Z')).toBe(BASE);
    expect(parseUtc('2026-01-02T03:04:05.1Z')).toBe(BASE + 100);
    expect(parseUtc('2026-01-02T03:04:05.12Z')).toBe(BASE + 120);
    expect(parseUtc('2026-01-02T03:04:05.123Z')).toBe(BASE + 123);
    expect(parseUtc('2026-01-02T03:04:05.1234Z')).toBe(BASE + 123);
    expect(parseUtc('2026-01-02T03:04:05.123999999Z')).toBe(BASE + 123);
    expect(parseUtc('2026-01-02T03:04:05.999999999Z')).toBe(BASE + 999);
  });
  it('rejects 10 digits, an empty fraction, no Z and a bad calendar date', () => {
    expect(parseUtc('2026-01-02T03:04:05.1234567890Z')).toBeNaN();
    expect(parseUtc('2026-01-02T03:04:05.Z')).toBeNaN();
    expect(parseUtc('2026-01-02T03:04:05.123456789')).toBeNaN();
    expect(parseUtc('2026-02-30T03:04:05.123456789Z')).toBeNaN();
    expect(parseUtc('2026-01-02T24:00:00.000000001Z')).toBeNaN();
  });
});
