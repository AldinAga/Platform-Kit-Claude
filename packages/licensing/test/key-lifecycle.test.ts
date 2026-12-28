// Author: Ald1n <https://ald1n.com>
// Key lifecycle: revoked (removed from the set), retiring (active_until set) and rotated keys,
// seen from licence verification (evaluateLicense) and key-set acceptance (acceptKeySet).
// Fixtures use real keys and the real signers; expectations come from SPEC section 5, not from the code.
import { describe, expect, it } from 'vitest';
import { EMPTY_MEMORY, evaluateLicense } from '../src/evaluate.js';
import { acceptKeySet, signKeySet, type KeySet, type PublicKeyEntry } from '../src/keyset.js';
import { generateSigningKeyPair, signPayload } from '../src/signing.js';
import type { LicensePayload } from '../src/types.js';

const pair = () => {
  const p = generateSigningKeyPair();
  return { publicKey: p.publicKey, privateKeyPem: p.privateKeyPem };
};
const K1 = pair();
const K2 = pair();
const K3 = pair();
const signer = (id: string, k: { privateKeyPem: string }) => ({ keyId: id, privateKeyPem: k.privateKeyPem });
const entry = (
  key_id: string,
  k: { publicKey: string },
  active_from: string,
  active_until: string | null = null
): PublicKeyEntry => ({ key_id, public_key: k.publicKey, active_from, active_until });

const plus = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString();
const licence = (issued_at: string, s: { keyId: string; privateKeyPem: string }, over: Partial<LicensePayload> = {}) =>
  signPayload(
    {
      type: 'license',
      license_id: 'lic-1',
      revision: 1,
      client_id: 'c-1',
      product: 'hotel',
      installation_id: 'inst-1',
      subscription_status: 'active',
      modules: ['hotel.core'],
      limits: {},
      issued_at,
      valid_until: plus(issued_at, 30),
      grace_until: plus(issued_at, 37),
      expiry_mode: 'safe_mode',
      claims: {},
      ...over,
    } satisfies LicensePayload,
    s
  );

/** Evaluates one hour after issue unless a clock is given. */
function verdict(envelope: unknown, keySet: KeySet, issuedAt: string, nowMs?: number) {
  const now = new Date(nowMs ?? Date.parse(issuedAt) + 3_600_000);
  const r = evaluateLicense({ envelope, installationId: 'inst-1', keySet, memory: EMPTY_MEMORY, now });
  return r.state === 'INVALID' ? `INVALID/${r.reason}` : r.state;
}

describe('licence under a retiring key: the window edges are inclusive, to the millisecond', () => {
  const UNTIL = '2026-10-10T08:00:00Z';
  const retiring: KeySet = {
    issued_at: '2026-10-11T00:00:00Z',
    keys: [entry('old', K1, '2026-01-01T00:00:00Z', UNTIL), entry('new', K2, '2026-10-10T08:00:00.001Z')],
  };
  const sign = (at: string, id: 'old' | 'new') => licence(at, signer(id, id === 'old' ? K1 : K2));

  it('issued_at equal to active_until is accepted, one ms later is unknown_key', () => {
    expect(verdict(sign(UNTIL, 'old'), retiring, UNTIL)).toBe('VALID');
    const late = '2026-10-10T08:00:00.001Z';
    expect(verdict(sign(late, 'old'), retiring, late)).toBe('INVALID/unknown_key');
  });
  it('issued_at equal to active_from is accepted, one ms earlier is unknown_key', () => {
    const from = '2026-10-10T08:00:00.001Z';
    expect(verdict(sign(from, 'new'), retiring, from)).toBe('VALID');
    expect(verdict(sign(UNTIL, 'new'), retiring, UNTIL)).toBe('INVALID/unknown_key');
  });
  it('the licence stays valid for evaluations long after the key retired (retirement is not revocation)', () => {
    const env = sign(UNTIL, 'old');
    expect(verdict(env, retiring, UNTIL, Date.parse(UNTIL) + 20 * 86_400_000)).toBe('VALID');
  });
});

describe('licence under a key identity mismatch', () => {
  const set: KeySet = {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [entry('a', K1, '2026-01-01T00:00:00Z'), entry('b', K2, '2026-01-01T00:00:00Z')],
  };
  const AT = '2026-10-10T08:00:00Z';
  it('a signature by key a that names key b is bad_signature, and the reverse', () => {
    expect(verdict(licence(AT, signer('b', K1)), set, AT)).toBe('INVALID/bad_signature');
    expect(verdict(licence(AT, signer('a', K2)), set, AT)).toBe('INVALID/bad_signature');
  });
  it('a key_id re-pointed at a different public key rejects licences of the old key (bad_signature, not unknown_key)', () => {
    const replaced: KeySet = { ...set, keys: [entry('a', K3, '2026-01-01T00:00:00Z')] };
    expect(verdict(licence(AT, signer('a', K1)), replaced, AT)).toBe('INVALID/bad_signature');
  });
});

describe('key rotation chain: old -> new -> newer', () => {
  const R0: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [entry('k1', K1, '2026-01-01T00:00:00Z')] };
  // Hop 1 (signed by k1): k1 gets an end date at the end of December, k2 opens in June.
  const k1Retiring = entry('k1', K1, '2026-01-01T00:00:00Z', '2026-12-31T23:59:59Z');
  const k2 = entry('k2', K2, '2026-06-01T00:00:00Z');
  const S1 = signKeySet({ type: 'keyset', issued_at: '2026-06-01T00:00:00Z', keys: [k1Retiring, k2] }, signer('k1', K1));
  // Hop 2 (signed by k2): k1 is dropped, k3 opens.
  const k3 = entry('k3', K3, '2026-09-01T00:00:00Z');
  const S2 = signKeySet({ type: 'keyset', issued_at: '2026-09-01T00:00:00Z', keys: [k2, k3] }, signer('k2', K2));
  // Hop 3 (signed by k3): k2 stays, so a replayed S2 still has a trusted signer.
  const S3 = signKeySet({ type: 'keyset', issued_at: '2026-12-01T00:00:00Z', keys: [k2, k3] }, signer('k3', K3));

  const accept = (s: unknown, t: KeySet) => {
    const r = acceptKeySet(s, t);
    if (!r.ok) throw new Error(`unexpected ${r.reason}`);
    return r.keySet;
  };
  const afterS1 = accept(S1, R0);
  const afterS2 = accept(S2, afterS1);
  const afterS3 = accept(S3, afterS2);

  it('walks the whole chain in order and ends on the newest set', () => {
    expect(afterS3.issued_at).toBe('2026-12-01T00:00:00Z');
    expect(afterS3.keys.map((k) => k.key_id)).toEqual(['k2', 'k3']);
  });
  it('a hop cannot be skipped: the newest set is signed by a key the root has never trusted', () => {
    expect(acceptKeySet(S3, R0)).toEqual({ ok: false, reason: 'unknown_key' });
    expect(acceptKeySet(S2, R0)).toEqual({ ok: false, reason: 'unknown_key' });
  });
  it('a replay of an accepted hop is not accepted again: stale while its signer is still open-ended', () => {
    expect(acceptKeySet(S2, afterS3)).toEqual({ ok: false, reason: 'stale_keyset' }); // k2 still trusted, so the order rule decides
    expect(acceptKeySet(S2, afterS2)).toEqual({ ok: false, reason: 'stale_keyset' });
  });
  it('replaying the hop that retired its own signer fails earlier: the signer is retiring now (unknown_key)', () => {
    expect(acceptKeySet(S1, afterS1)).toEqual({ ok: false, reason: 'unknown_key' });
  });
  it('a replay whose signer was dropped in between is unknown_key', () => {
    expect(acceptKeySet(S1, afterS2)).toEqual({ ok: false, reason: 'unknown_key' });
  });
  it('the key retired by hop 1 cannot sign hop 2 even though it is still in the set', () => {
    expect(afterS1.keys.map((k) => k.key_id)).toEqual(['k1', 'k2']);
    const byRetired = signKeySet({ type: 'keyset', issued_at: '2026-07-01T00:00:00Z', keys: [k2] }, signer('k1', K1));
    expect(acceptKeySet(byRetired, afterS1)).toEqual({ ok: false, reason: 'unknown_key' });
  });
  it('a stale set is reported as stale even when it is also past its expires_at (order rule 6 before expiry)', () => {
    const old = signKeySet(
      { type: 'keyset', issued_at: '2026-01-01T00:00:00Z', expires_at: '2026-02-01T00:00:00Z', keys: [entry('k1', K1, '2026-01-01T00:00:00Z')] },
      signer('k1', K1)
    );
    expect(acceptKeySet(old, R0, new Date('2026-03-01T00:00:00Z'))).toEqual({ ok: false, reason: 'stale_keyset' });
  });

  describe('the same licence, judged under each set of the chain', () => {
    const byK1 = licence('2026-05-15T08:00:00Z', signer('k1', K1)); // inside k1's window
    const byK2 = licence('2026-07-01T08:00:00Z', signer('k2', K2));
    const byK3 = licence('2026-10-01T08:00:00Z', signer('k3', K3));
    it('a licence of the retiring key is valid until the set that drops the key (the only revocation)', () => {
      expect(verdict(byK1, R0, '2026-05-15T08:00:00Z')).toBe('VALID');
      expect(verdict(byK1, afterS1, '2026-05-15T08:00:00Z')).toBe('VALID');
      expect(verdict(byK1, afterS2, '2026-05-15T08:00:00Z')).toBe('INVALID/unknown_key');
      expect(verdict(byK1, afterS3, '2026-05-15T08:00:00Z')).toBe('INVALID/unknown_key');
    });
    it('a licence of a key is refused until the set that introduces it is accepted', () => {
      expect(verdict(byK2, R0, '2026-07-01T08:00:00Z')).toBe('INVALID/unknown_key');
      expect(verdict(byK2, afterS1, '2026-07-01T08:00:00Z')).toBe('VALID');
      expect(verdict(byK3, afterS1, '2026-10-01T08:00:00Z')).toBe('INVALID/unknown_key');
      expect(verdict(byK3, afterS2, '2026-10-01T08:00:00Z')).toBe('VALID');
    });
  });
});
