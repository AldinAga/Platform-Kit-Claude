import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { acceptKeySet, findKey, signKeySet, type KeySet, type PublicKeyEntry } from './keyset.js';
import { generateSigningKeyPair, signPayload } from './signing.js';

const entry = {
  key_id: 'sig-1',
  public_key: 'pk-1',
  active_from: '2026-01-01T00:00:00Z',
  active_until: '2026-06-01T00:00:00Z',
};
const keySet: KeySet = {
  issued_at: '2026-01-01T00:00:00Z',
  keys: [entry, { ...entry, key_id: 'open', active_until: null }],
};
const at = (s: string) => new Date(s);

describe('findKey', () => {
  it('honours active_from inclusively', () => {
    expect(findKey(keySet, 'sig-1', at('2026-01-01T00:00:00Z'))).toEqual(entry);
    expect(findKey(keySet, 'sig-1', at('2025-12-31T23:59:59.999Z'))).toBeNull();
  });
  it('honours active_until inclusively', () => {
    expect(findKey(keySet, 'sig-1', at('2026-06-01T00:00:00Z'))).toEqual(entry);
    expect(findKey(keySet, 'sig-1', at('2026-06-01T00:00:00.001Z'))).toBeNull();
  });
  it('treats active_until null as open-ended', () => {
    expect(findKey(keySet, 'open', at('2099-01-01T00:00:00Z'))?.key_id).toBe('open');
  });
  it('returns null for an unknown key id', () => {
    expect(findKey(keySet, 'nope', at('2026-03-01T00:00:00Z'))).toBeNull();
  });
  it('matches nothing when a bound is malformed', () => {
    const loose: KeySet = { ...keySet, keys: [{ ...entry, active_from: '2026-01-01' }] };
    expect(findKey(loose, 'sig-1', at('2026-03-01T00:00:00Z'))).toBeNull();
    const badUntil: KeySet = { ...keySet, keys: [{ ...entry, active_until: 'garbage' }] };
    expect(findKey(badUntil, 'sig-1', at('2026-03-01T00:00:00Z'))).toBeNull();
  });
  it('returns null for an invalid instant instead of matching', () => {
    expect(findKey(keySet, 'open', new Date('garbage'))).toBeNull();
  });
});

describe('acceptKeySet', () => {
  const pair1 = generateSigningKeyPair();
  const pair2 = generateSigningKeyPair();
  const pairAttacker = generateSigningKeyPair();
  const k1Signer = { keyId: 'k1', privateKeyPem: pair1.privateKeyPem };
  const k2Signer = { keyId: 'k2', privateKeyPem: pair2.privateKeyPem };
  const mk = (key_id: string, public_key: string, until: string | null = null): PublicKeyEntry => ({
    key_id,
    public_key,
    active_from: '2026-01-01T00:00:00Z',
    active_until: until,
  });
  const k1Entry = mk('k1', pair1.publicKey);
  const k2Entry = mk('k2', pair2.publicKey);
  const attackerEntry = mk('evil', pairAttacker.publicKey);
  const TRUSTED_ISSUED_AT = '2026-01-01T00:00:00Z';
  const trusted = (keys: PublicKeyEntry[], issued_at = TRUSTED_ISSUED_AT): KeySet => ({
    issued_at,
    keys,
  });
  const payloadWith = (keys: PublicKeyEntry[], issued_at = '2026-10-10T00:00:00Z') => ({
    type: 'keyset' as const,
    issued_at,
    keys,
  });
  // Signs without signKeySet's validation, so the verifier's own checks are what
  // reject these sets; a signer-side refusal would hide a missing verifier check.
  const signRaw = (payload: unknown, signer = k1Signer) => signPayload(payload, signer);
  const badFormat = { ok: false, reason: 'bad_format' };

  it('accepts a key set signed by a trusted key and returns the new keys and issued_at', () => {
    const r = acceptKeySet(
      signKeySet(payloadWith([k1Entry, k2Entry]), k1Signer),
      trusted([k1Entry])
    );
    expect(r).toEqual({
      ok: true,
      keySet: { issued_at: '2026-10-10T00:00:00Z', keys: [k1Entry, k2Entry] },
    });
  });
  it('replaces the trusted set: a key absent from the new set is dropped', () => {
    const r = acceptKeySet(signKeySet(payloadWith([k2Entry]), k1Signer), trusted([k1Entry]));
    expect(r).toEqual({ ok: true, keySet: { issued_at: '2026-10-10T00:00:00Z', keys: [k2Entry] } });
  });
  it('rejects a key set signed by an untrusted key', () => {
    expect(acceptKeySet(signKeySet(payloadWith([k2Entry]), k2Signer), trusted([k1Entry]))).toEqual({
      ok: false,
      reason: 'unknown_key',
    });
  });
  it('rejects a key set whose keys were changed after signing', () => {
    const s = signKeySet(payloadWith([k1Entry]), k1Signer);
    const forged = { ...s, payload: { ...s.payload, keys: [k1Entry, attackerEntry] } };
    expect(acceptKeySet(forged, trusted([k1Entry]))).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });
  it('rejects a key set signed by a trusted key that was retired before issued_at', () => {
    const retired = mk('k1', pair1.publicKey, '2026-05-01T00:00:00Z');
    expect(acceptKeySet(signKeySet(payloadWith([k2Entry]), k1Signer), trusted([retired]))).toEqual({
      ok: false,
      reason: 'unknown_key',
    });
  });
  // A key kept in the set with a closing date is retiring; if it could still sign sets,
  // a leaked retired key could backdate one into its window.
  it('rejects a key set signed by a trusted key that has an active_until, even inside its window', () => {
    const closing = mk('k1', pair1.publicKey, '2026-12-31T00:00:00Z');
    expect(acceptKeySet(signKeySet(payloadWith([k2Entry]), k1Signer), trusted([closing]))).toEqual({
      ok: false,
      reason: 'unknown_key',
    });
  });
  it('rejects a key set issued before the trusted key became active', () => {
    const s = signKeySet(payloadWith([k2Entry], '2025-12-31T23:59:59Z'), k1Signer);
    expect(acceptKeySet(s, trusted([k1Entry], '2025-01-01T00:00:00Z'))).toEqual({
      ok: false,
      reason: 'unknown_key',
    });
  });

  // C1: without an ordering rule, an old set that still verifies (its signer is
  // still trusted) could be replayed to bring back a key a later set revoked.
  describe('replay', () => {
    const older = signKeySet(payloadWith([k1Entry, attackerEntry], '2026-03-01T00:00:00Z'), k1Signer);
    const newer = signKeySet(payloadWith([k1Entry], '2026-04-01T00:00:00Z'), k1Signer);

    it('rejects a replayed older set after a newer one was accepted', () => {
      const first = acceptKeySet(older, trusted([k1Entry]));
      expect(first.ok).toBe(true);
      const second = first.ok ? acceptKeySet(newer, first.keySet) : first;
      expect(second).toEqual({
        ok: true,
        keySet: { issued_at: '2026-04-01T00:00:00Z', keys: [k1Entry] },
      });
      if (!second.ok) return;
      expect(acceptKeySet(older, second.keySet)).toEqual({ ok: false, reason: 'stale_keyset' });
    });
    it('rejects a set whose issued_at equals the trusted one (the same set again)', () => {
      expect(acceptKeySet(newer, trusted([k1Entry], '2026-04-01T00:00:00Z'))).toEqual({
        ok: false,
        reason: 'stale_keyset',
      });
    });
    it('accepts a set one millisecond newer than the trusted one', () => {
      expect(acceptKeySet(newer, trusted([k1Entry], '2026-03-31T23:59:59.999Z')).ok).toBe(true);
    });
    // A corrupt trusted issued_at compares false against everything, which would
    // silently switch the replay guard off; the host's storage is broken, so throw.
    it.each(['2026-04-01', 'garbage', undefined])(
      'throws TypeError when the trusted set has issued_at %j',
      (bad) => {
        const t = { keys: [k1Entry], issued_at: bad } as unknown as KeySet;
        expect(() => acceptKeySet(newer, t)).toThrow(TypeError);
      }
    );
  });

  // I2: the type discriminator keeps a signature made for one kind of document from
  // being accepted as the other.
  describe('type discriminator', () => {
    it('rejects a correctly signed set whose type is "license"', () => {
      const s = signRaw({ ...payloadWith([k1Entry]), type: 'license' });
      expect(acceptKeySet(s, trusted([k1Entry]))).toEqual(badFormat);
    });
    it('rejects a correctly signed set with no type', () => {
      const { type: _drop, ...untyped } = payloadWith([k1Entry]);
      expect(acceptKeySet(signRaw(untyped), trusted([k1Entry]))).toEqual(badFormat);
    });
  });

  describe('malformed input', () => {
    const good = () => signKeySet(payloadWith([k1Entry]), k1Signer);
    const t = trusted([k1Entry]);
    it.each([null, undefined, 'x', 42, [], {}])('rejects non-envelope %j', (v) => {
      expect(acceptKeySet(v, t)).toEqual(badFormat);
    });
    it('rejects an envelope missing its payload', () => {
      expect(acceptKeySet({ format: 1 }, t)).toEqual(badFormat);
    });
    it('rejects a wrong format version', () => {
      expect(acceptKeySet({ ...good(), format: 2 }, t)).toEqual(badFormat);
    });
    it('rejects a non-string key_id', () => {
      expect(acceptKeySet({ ...good(), key_id: 7 }, t)).toEqual(badFormat);
    });
    it('rejects a non-string signature', () => {
      expect(acceptKeySet({ ...good(), signature: null }, t)).toEqual(badFormat);
    });
    it('rejects an issued_at without the Z suffix', () => {
      const s = signRaw(payloadWith([k1Entry], '2026-10-10T00:00:00+00:00'));
      expect(acceptKeySet(s, t)).toEqual(badFormat);
    });
    it('rejects a non-string issued_at', () => {
      const s = good();
      expect(acceptKeySet({ ...s, payload: { ...s.payload, issued_at: 5 } }, t)).toEqual(badFormat);
    });
    it('rejects keys that is not an array', () => {
      const s = good();
      expect(acceptKeySet({ ...s, payload: { ...s.payload, keys: {} } }, t)).toEqual(badFormat);
    });
    it('rejects a key entry missing a field', () => {
      const s = good();
      const broken = { key_id: 'k1', public_key: pair1.publicKey, active_until: null };
      expect(acceptKeySet({ ...s, payload: { ...s.payload, keys: [broken] } }, t)).toEqual(
        badFormat
      );
    });
    it('rejects a key entry whose active_until is neither string nor null', () => {
      const s = good();
      const broken = { ...k1Entry, active_until: 5 };
      expect(acceptKeySet({ ...s, payload: { ...s.payload, keys: [broken] } }, t)).toEqual(
        badFormat
      );
    });
    // Each of these is correctly signed, so only the structural check can reject
    // them; a signature failure would report a different reason.
    it('rejects an empty key list, which would revoke every key', () => {
      expect(acceptKeySet(signRaw(payloadWith([])), t)).toEqual(badFormat);
    });
    it('rejects an entry whose active_from is after its active_until', () => {
      const backwards = {
        ...k1Entry,
        active_from: '2026-06-01T00:00:00Z',
        active_until: '2026-01-01T00:00:00Z',
      };
      expect(acceptKeySet(signRaw(payloadWith([backwards])), t)).toEqual(badFormat);
    });
    it('rejects a duplicate key_id within one set', () => {
      const twin = { ...k1Entry, public_key: pair2.publicKey };
      expect(acceptKeySet(signRaw(payloadWith([k1Entry, twin])), t)).toEqual(badFormat);
    });
    it('rejects a non-UTC active_from', () => {
      const loose = { ...k1Entry, active_from: '2026-01-01' };
      expect(acceptKeySet(signRaw(payloadWith([loose])), t)).toEqual(badFormat);
    });
    it('rejects an unparsable active_until', () => {
      const loose = { ...k1Entry, active_until: 'garbage' };
      expect(acceptKeySet(signRaw(payloadWith([loose])), t)).toEqual(badFormat);
    });
    it('rejects an impossible calendar date in a key timestamp', () => {
      const loose = { ...k1Entry, active_from: '2026-02-30T00:00:00Z' };
      expect(acceptKeySet(signRaw(payloadWith([loose])), t)).toEqual(badFormat);
    });
    it('rejects a set issued at an impossible calendar date', () => {
      const s = signRaw(payloadWith([k1Entry], '2026-02-30T00:00:00Z'));
      expect(acceptKeySet(s, t)).toEqual(badFormat);
    });
  });
});

// I3: the Admin Panel must fail at issue time; a malformed set that reached the fleet
// would be refused everywhere, or worse, accepted and leave no key able to sign again.
describe('signKeySet validation', () => {
  const pair = generateSigningKeyPair();
  const signer = { keyId: 'k1', privateKeyPem: pair.privateKeyPem };
  const open: PublicKeyEntry = {
    key_id: 'k1',
    public_key: pair.publicKey,
    active_from: '2026-01-01T00:00:00Z',
    active_until: null,
  };
  const base = { type: 'keyset' as const, issued_at: '2026-10-10T00:00:00Z', keys: [open] };

  it('signs a well-formed set', () => {
    expect(signKeySet(base, signer).payload).toEqual(base);
  });
  it.each<[string, unknown]>([
    ['wrong type', { ...base, type: 'license' }],
    ['missing type', { issued_at: base.issued_at, keys: base.keys }],
    ['zone-less issued_at', { ...base, issued_at: '2026-10-10T00:00:00' }],
    ['empty keys', { ...base, keys: [] }],
    ['duplicate key_id', { ...base, keys: [open, { ...open, active_until: '2026-12-01T00:00:00Z' }] }],
    [
      'reversed window',
      {
        ...base,
        keys: [
          open,
          {
            ...open,
            key_id: 'k2',
            active_from: '2026-06-01T00:00:00Z',
            active_until: '2026-01-01T00:00:00Z',
          },
        ],
      },
    ],
    ['malformed entry', { ...base, keys: [{ ...open, active_from: 'garbage' }] }],
    // Every key closing means no later set can ever be accepted (rule 4).
    ['no open-ended key', { ...base, keys: [{ ...open, active_until: '2027-01-01T00:00:00Z' }] }],
  ])('throws TypeError for %s', (_name, payload) => {
    expect(() => signKeySet(payload as never, signer)).toThrow(TypeError);
  });
  // Verifiers do not check public_key bytes, so a malformed open-ended key would be
  // accepted fleet-wide and then break every later signature under its key_id.
  describe('public_key must be exactly 32 canonical bytes', () => {
    const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64url');
    // Same 32 bytes, but the last character carries non-zero trailing bits.
    const nonCanonical = () => {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      const k = b64(32);
      return k.slice(0, -1) + alphabet[alphabet.indexOf(k.slice(-1)) | 1];
    };
    it.each<[string, () => string]>([
      ['a padded key', () => pair.publicKey + '='],
      ['a 31-byte key', () => b64(31)],
      ['a 33-byte key', () => b64(33)],
      ['a non-canonical trailing-bit variant', nonCanonical],
      ['a placeholder that is not base64url', () => 'pk-1!'],
    ])('throws TypeError naming the key_id for %s', (_name, make) => {
      const bad = { ...base, keys: [{ ...open, public_key: make() }] };
      expect(() => signKeySet(bad, signer)).toThrow(TypeError);
      expect(() => signKeySet(bad, signer)).toThrow(/k1/);
    });
    it('checks every entry, not only the open-ended one', () => {
      const retired = { ...open, key_id: 'old', public_key: b64(31), active_until: '2026-06-01T00:00:00Z' };
      expect(() => signKeySet({ ...base, keys: [open, retired] }, signer)).toThrow(/old/);
    });
    it('the trailing-bit fixture really is a different encoding of 32 bytes', () => {
      const v = nonCanonical();
      expect(v).not.toBe(b64(32));
      expect(Buffer.from(v, 'base64url').length).toBe(32);
    });
  });
  it('throws TypeError for a non-Ed25519 private key', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    expect(() => signKeySet(base, { keyId: 'k1', privateKeyPem: rsa })).toThrow(TypeError);
  });
});
