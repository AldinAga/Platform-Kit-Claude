import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashCode } from './hash.js';

const vectors = JSON.parse(
  readFileSync(resolve(process.cwd(), 'vectors/codes.json'), 'utf8'),
) as { hash: { input: string; sha256: string }[] };

describe('hashCode equals POS sha256Hex of the normalized code', () => {
  it.each(vectors.hash)('$input', ({ input, sha256 }) => {
    expect(hashCode(input)).toBe(sha256);
  });

  it('hashes the displayed and the typed form identically', () => {
    expect(hashCode('K7QM 3XPA')).toBe(hashCode('k7qm-3xpa'));
  });
});
