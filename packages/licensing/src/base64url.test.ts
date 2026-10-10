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
});
