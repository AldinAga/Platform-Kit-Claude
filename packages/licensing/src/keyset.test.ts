import { describe, expect, it } from 'vitest';
import { acceptKeySet, findKey, signKeySet, type KeySet, type PublicKeyEntry } from './keyset.js';
import { generateSigningKeyPair } from './signing.js';

const entry = {
  key_id: 'sig-1',
  public_key: 'pk-1',
  active_from: '2026-01-01T00:00:00Z',
  active_until: '2026-06-01T00:00:00Z',
};
const keySet: KeySet = { keys: [entry, { ...entry, key_id: 'open', active_until: null }] };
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
    const loose: KeySet = { keys: [{ ...entry, active_from: '2026-01-01' }] };
    expect(findKey(loose, 'sig-1', at('2026-03-01T00:00:00Z'))).toBeNull();
    const badUntil: KeySet = { keys: [{ ...entry, active_until: 'garbage' }] };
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
  const trusted = (keys: PublicKeyEntry[]): KeySet => ({ keys });
  const payloadWith = (keys: PublicKeyEntry[], issued_at = '2026-10-10T00:00:00Z') => ({
    issued_at,
    keys,
  });
  const badFormat = { ok: false, reason: 'bad_format' };

  it('accepts a key set signed by a trusted key and returns the new keys', () => {
    const r = acceptKeySet(
      signKeySet({ issued_at: '2026-10-10T00:00:00Z', keys: [k1Entry, k2Entry] }, k1Signer),
      trusted([k1Entry])
    );
    expect(r).toEqual({ ok: true, keySet: { keys: [k1Entry, k2Entry] } });
  });
  it('replaces the trusted set: a key absent from the new set is dropped', () => {
    const r = acceptKeySet(signKeySet(payloadWith([k2Entry]), k1Signer), trusted([k1Entry]));
    expect(r).toEqual({ ok: true, keySet: { keys: [k2Entry] } });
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
    expect(acceptKeySet(s, trusted([k1Entry]))).toEqual({ ok: false, reason: 'unknown_key' });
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
      const s = signKeySet(payloadWith([k1Entry], '2026-10-10T00:00:00+00:00'), k1Signer);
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
      expect(acceptKeySet(signKeySet(payloadWith([]), k1Signer), t)).toEqual(badFormat);
    });
    it('rejects an entry whose active_from is after its active_until', () => {
      const backwards = {
        ...k1Entry,
        active_from: '2026-06-01T00:00:00Z',
        active_until: '2026-01-01T00:00:00Z',
      };
      expect(acceptKeySet(signKeySet(payloadWith([backwards]), k1Signer), t)).toEqual(badFormat);
    });
    it('rejects a duplicate key_id within one set', () => {
      const twin = { ...k1Entry, public_key: pair2.publicKey };
      expect(acceptKeySet(signKeySet(payloadWith([k1Entry, twin]), k1Signer), t)).toEqual(
        badFormat
      );
    });
    it('rejects a non-UTC active_from', () => {
      const loose = { ...k1Entry, active_from: '2026-01-01' };
      expect(acceptKeySet(signKeySet(payloadWith([loose]), k1Signer), t)).toEqual(badFormat);
    });
    it('rejects an unparsable active_until', () => {
      const loose = { ...k1Entry, active_until: 'garbage' };
      expect(acceptKeySet(signKeySet(payloadWith([loose]), k1Signer), t)).toEqual(badFormat);
    });
    it('rejects an impossible calendar date in a key timestamp', () => {
      const loose = { ...k1Entry, active_from: '2026-02-30T00:00:00Z' };
      expect(acceptKeySet(signKeySet(payloadWith([loose]), k1Signer), t)).toEqual(badFormat);
    });
    it('rejects a set issued at an impossible calendar date', () => {
      const s = signKeySet(payloadWith([k1Entry], '2026-02-30T00:00:00Z'), k1Signer);
      expect(acceptKeySet(s, t)).toEqual(badFormat);
    });
  });
});
