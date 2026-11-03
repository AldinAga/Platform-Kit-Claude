// @vitest-environment jsdom
// Runs under jsdom so the module is proven to load and work without any Node-only global.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  DEFAULT_TTL_MS,
  formatCode,
  generateCode,
  normalizeCode,
} from './codes.js';

const vectors = JSON.parse(
  readFileSync(resolve(process.cwd(), 'vectors/codes.json'), 'utf8'),
) as {
  normalize: { input: string; expect: string }[];
  format_code: { input: string; expect: string }[];
};

describe('constants', () => {
  it('pins length and TTL', () => {
    expect(CODE_LENGTH).toBe(8);
    expect(DEFAULT_TTL_MS).toBe(600000);
  });

  it('alphabet has no look-alike characters 0 1 O I', () => {
    for (const ch of ['0', '1', 'O', 'I']) expect(CODE_ALPHABET).not.toContain(ch);
    expect(CODE_ALPHABET).toBe('ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
  });
});

describe('generateCode', () => {
  it('is uniform over the alphabet', () => {
    // byte % length is only unbiased when the length divides 256.
    expect(256 % CODE_ALPHABET.length).toBe(0);
    const counts = new Map<string, number>();
    for (const ch of CODE_ALPHABET) counts.set(ch, 0);
    for (let i = 0; i < 4000; i++) {
      const code = generateCode();
      expect(code).toHaveLength(CODE_LENGTH);
      for (const ch of code) counts.set(ch, (counts.get(ch) ?? -1) + 1);
    }
    for (const [ch, n] of counts) {
      expect(n, `symbol ${ch}`).toBeGreaterThanOrEqual(800);
      expect(n, `symbol ${ch}`).toBeLessThanOrEqual(1200);
    }
  });

  it('maps bytes with byte % 32 from an injected source', () => {
    const code = generateCode((n) => Uint8Array.from({ length: n }, (_, i) => i + 32 * 3));
    expect(code).toBe(CODE_ALPHABET.slice(0, 8));
  });

  it('asks the source for exactly CODE_LENGTH bytes', () => {
    let asked = -1;
    generateCode((n) => {
      asked = n;
      return new Uint8Array(n);
    });
    expect(asked).toBe(CODE_LENGTH);
  });
});

describe('codes module imports no node builtins', () => {
  it('loads and generates in a browser-like environment', () => {
    expect(typeof window).toBe('object');
    expect(generateCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });

  it('has no node: import in its source', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/pairing/codes.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]node:/);
    expect(src).not.toMatch(/require\(/);
  });
});

describe('normalizeCode vectors', () => {
  it.each(vectors.normalize)('$input', ({ input, expect: want }) => {
    expect(normalizeCode(input)).toBe(want);
  });
});

describe('formatCode vectors', () => {
  it.each(vectors.format_code)('$input', ({ input, expect: want }) => {
    expect(formatCode(input)).toBe(want);
  });
});
