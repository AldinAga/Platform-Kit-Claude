import { describe, expect, it } from 'vitest';
import { hashCredential, mintCredential, verifyCredential } from './credentials.js';

describe('device credentials', () => {
  it('mints 64 hex characters and a different value each time', () => {
    const a = mintCredential();
    const b = mintCredential();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it('hashes to lower-case SHA-256 hex', () => {
    // sha256("abc"), independent of the implementation.
    expect(hashCredential('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('verifies the right credential and rejects a wrong one', () => {
    const c = mintCredential();
    const stored = hashCredential(c);
    expect(verifyCredential(stored, c)).toBe(true);
    expect(verifyCredential(stored, mintCredential())).toBe(false);
  });

  it('verifyCredential(null, "x") is false', () => {
    expect(verifyCredential(null, 'x')).toBe(false);
  });

  it('is false when the presented credential is undefined', () => {
    expect(verifyCredential(hashCredential('x'), undefined)).toBe(false);
  });

  it('is false, without throwing, for non-string values', () => {
    expect(verifyCredential(123 as any, 'x')).toBe(false);
    expect(verifyCredential(hashCredential('x'), 123 as any)).toBe(false);
    expect(verifyCredential({} as any, 'x')).toBe(false);
    expect(verifyCredential(hashCredential('x'), {} as any)).toBe(false);
  });

  it('is false, without throwing, when the stored hash has a different length', () => {
    expect(verifyCredential('abcd', 'x')).toBe(false);
    expect(verifyCredential(hashCredential('x') + '00', 'x')).toBe(false);
  });
});
