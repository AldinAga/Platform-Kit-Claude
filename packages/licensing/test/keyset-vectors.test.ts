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
    const r = acceptKeySet(c.signed, c.trusted, c.now === undefined ? undefined : new Date(c.now));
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
      'expired_keyset',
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
      'accept_with_expires_at',
      'expires_at_ignored_without_clock',
      'accept_one_ms_before_expires_at',
      'expired_at_expires_at',
      'expired_long_after',
      'expires_at_equals_issued_at',
      'expires_at_before_issued_at',
      'expires_at_not_a_timestamp',
      'expires_at_null',
      'expired_trusted_set_accepts_successor',
      'accept_retiring_old_key',
      'second_hop_removes_old_key',
      'removed_key_cannot_sign_next',
      'old_set_cannot_restore_removed_key',
    ]);
  });
});
