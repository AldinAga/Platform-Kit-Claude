import { describe, expect, it } from 'vitest';
import { canonicalize } from './canonicalize.js';

describe('canonicalize', () => {
  it('sorts keys by UTF-16 code units, recursively', () => {
    expect(canonicalize({ b: 1, a: { d: true, c: null } })).toBe('{"a":{"c":null,"d":true},"b":1}');
  });
  it('keeps array order and serializes numbers like ES2015 JSON', () => {
    expect(canonicalize([3, 1.5, -0, 1e21])).toBe('[3,1.5,0,1e+21]');
  });
  it('passes non-ASCII text through unescaped', () => {
    expect(canonicalize({ naziv: 'Ćevapdžinica Đurđa 🍽' })).toBe(
      '{"naziv":"Ćevapdžinica Đurđa 🍽"}',
    );
  });
  it.each([NaN, Infinity, -Infinity, undefined, () => 1, 10n])('rejects %s', (v) => {
    expect(() => canonicalize({ x: v })).toThrow();
  });
  it('rejects undefined at the top level', () => {
    expect(() => canonicalize(undefined)).toThrow();
  });
});
