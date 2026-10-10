import { describe, expect, it } from 'vitest';
import { fromBase64Url, toBase64Url } from './base64url.js';

describe('base64url', () => {
  it('round-trips bytes without padding', () => {
    const bytes = new Uint8Array([0, 251, 255, 1]);
    expect(toBase64Url(bytes)).toBe('APv_AQ');
    expect(Array.from(fromBase64Url('APv_AQ'))).toEqual([0, 251, 255, 1]);
  });
  it('rejects characters outside the alphabet', () => {
    expect(() => fromBase64Url('AP+/AQ==')).toThrow();
  });
  it('rejects input of length 1 mod 4', () => {
    expect(() => fromBase64Url('A')).toThrow();
  });
  it('rejects non-zero trailing bits (non-canonical encoding)', () => {
    // Canonical form of the single byte 0x01 is 'AQ'; 'AR' decodes to the same byte.
    expect(() => fromBase64Url('AR')).toThrow();
    expect(Array.from(fromBase64Url('AQ'))).toEqual([1]);
  });
});
