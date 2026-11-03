import { beforeEach, describe, expect, it, vi } from 'vitest';

// Counts digests, so the test sees whether verifyCredential did the hashing work on each path.
const digests = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>();
  return {
    ...real,
    createHash: (algorithm: string) => {
      digests.count++;
      return real.createHash(algorithm);
    },
  };
});

const { hashCredential, verifyCredential } = await import('./credentials.js');

describe('verifyCredential does the same hashing work on every path', () => {
  beforeEach(() => {
    digests.count = 0;
  });

  it('hashes the presented value when a stored hash exists', () => {
    const stored = hashCredential('x');
    digests.count = 0;
    expect(verifyCredential(stored, 'x')).toBe(true);
    expect(digests.count).toBe(1);
  });

  it('hashes the presented value even when nothing is stored', () => {
    // An early return before hashing would answer an unknown device measurably faster than a known one.
    expect(verifyCredential(null, 'x')).toBe(false);
    expect(digests.count).toBe(1);
  });

  it('still never throws for non-string input', () => {
    expect(verifyCredential(null, undefined)).toBe(false);
    expect(verifyCredential({} as never, 123 as never)).toBe(false);
    expect(verifyCredential(hashCredential('x'), {} as never)).toBe(false);
  });
});
