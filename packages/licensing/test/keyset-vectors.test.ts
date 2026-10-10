import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { acceptKeySet } from '../src/index.js';
import { buildKeySetVectors, type KeySetVectorFile } from '../scripts/generate-vectors.js';

const file: KeySetVectorFile = JSON.parse(
  readFileSync(new URL('../vectors/keyset-v1.json', import.meta.url), 'utf8')
);

describe('key-set test vectors', () => {
  it('committed vectors match a fresh generation', () => {
    expect(buildKeySetVectors()).toEqual(file);
  });

  it.each(file.cases)('$name', (c) => {
    const r = acceptKeySet(c.signed, c.trusted);
    if (c.expect.ok) {
      expect(r).toEqual({ ok: true, keySet: c.expect.key_set });
    } else {
      expect(r).toEqual({ ok: false, reason: c.expect.reason });
    }
  });

  it('covers every rejection reason and an acceptance', () => {
    const outcomes = new Set(file.cases.map((c) => (c.expect.ok ? 'ok' : c.expect.reason)));
    expect([...outcomes].sort()).toEqual([
      'bad_format',
      'bad_signature',
      'ok',
      'stale_keyset',
      'unknown_key',
    ]);
  });

  it('contains every named case exactly once', () => {
    const names = file.cases.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([
      'accept',
      'untrusted_signer',
      'retiring_signer',
      'tampered',
      'empty_keys',
      'duplicate_key_id',
      'reversed_window',
      'replay_same_issued_at',
      'replay_older_issued_at',
      'wrong_type',
    ]);
  });
});
