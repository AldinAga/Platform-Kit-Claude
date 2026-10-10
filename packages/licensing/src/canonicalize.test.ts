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
  it('rejects non-plain objects instead of signing them as {}', () => {
    expect(() => canonicalize(new Date())).toThrow(TypeError);
    expect(() => canonicalize(new Map([['a', 1]]))).toThrow(TypeError);
    expect(() => canonicalize(new Set([1]))).toThrow(TypeError);
    expect(() => canonicalize({ nested: new Date() })).toThrow(TypeError);
  });
  it('accepts a null-prototype object', () => {
    const o = Object.create(null) as Record<string, unknown>;
    o.k = 1;
    expect(canonicalize(o)).toBe('{"k":1}');
  });
});
