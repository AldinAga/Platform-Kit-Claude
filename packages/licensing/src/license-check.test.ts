import { describe, expect, it } from 'vitest';
import {
  acceptKeySet,
  generateSigningKeyPair,
  signKeySet,
  signLicenseCheck,
  verifySignedLicenseCheck,
  type KeySet,
  type LicenseCheckPayload,
} from './index.js';

const NONCE = 'AbCdEfGhIjKlMnOp0123';
const payload: LicenseCheckPayload = {
  type: 'license_check',
  product: 'hotel',
  client_id: 'c-1',
  installation_id: null,
  nonce: NONCE,
  result: 'active',
  subscription_status: 'active',
  modules: ['pos'],
  limits: { rooms: 10 },
  current_period_end: '2026-12-31T00:00:00.000Z',
  grace_until: '2027-01-07T00:00:00.000Z',
  error_code: null,
  issued_at: '2026-12-21T10:00:00.000Z',
  expires_at: '2026-12-21T10:10:00.000Z',
};
const now = new Date('2026-12-21T10:01:00.000Z');
const expected = { product: 'hotel', clientId: 'c-1', nonce: NONCE };

function setup() {
  const k = generateSigningKeyPair();
  const signer = { keyId: 'k1', privateKeyPem: k.privateKeyPem };
  const keySet: KeySet = {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [{ key_id: 'k1', public_key: k.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }],
  };
  return { signer, keySet };
}

describe('signLicenseCheck', () => {
  it('refuses a payload the hubs would reject', () => {
    const { signer } = setup();
    expect(() => signLicenseCheck({ ...payload, expires_at: '2026-12-21T10:10:01.000Z' }, signer)).toThrow(/10 minutes/);
    expect(() => signLicenseCheck({ ...payload, type: 'license' } as never, signer)).toThrow(/license_check/);
    expect(() => signLicenseCheck({ ...payload, result: 'x' } as never, signer)).toThrow(/result/);
  });
});

describe('verifySignedLicenseCheck', () => {
  it('accepts what signLicenseCheck produced and returns its payload', () => {
    const { signer, keySet } = setup();
    const signed = signLicenseCheck(payload, signer);
    expect(verifySignedLicenseCheck({ signed, keySet, expected, now })).toEqual({ ok: true, payload });
  });

  it('throws when the caller sent no valid nonce: replay protection is not optional', () => {
    const { signer, keySet } = setup();
    const signed = signLicenseCheck(payload, signer);
    expect(() => verifySignedLicenseCheck({ signed, keySet, expected: { ...expected, nonce: 'short' }, now })).toThrow(TypeError);
  });

  it('rejects hostile shapes without throwing', () => {
    const { keySet } = setup();
    for (const signed of [undefined, null, 7, [], {}, { format: 1, key_id: 'k1', payload: {}, signature: 's' }]) {
      const r = verifySignedLicenseCheck({ signed, keySet, expected, now });
      expect(r.ok).toBe(false);
    }
  });

  it('after a rotation: unknown_key, then accepts once the new key set is taken', () => {
    const old = setup();
    const next = generateSigningKeyPair();
    const set2 = signKeySet(
      {
        type: 'keyset',
        issued_at: '2026-12-01T00:00:00Z',
        keys: [
          { key_id: 'k1', public_key: old.keySet.keys[0]!.public_key, active_from: '2026-01-01T00:00:00Z', active_until: '2026-12-15T00:00:00Z' },
          { key_id: 'k2', public_key: next.publicKey, active_from: '2026-12-01T00:00:00Z', active_until: null },
        ],
      },
      old.signer
    );
    const signed = signLicenseCheck(payload, { keyId: 'k2', privateKeyPem: next.privateKeyPem });
    // The hub still holds the pinned set: it must refetch, not guess.
    expect(verifySignedLicenseCheck({ signed, keySet: old.keySet, expected, now })).toEqual({ ok: false, reason: 'unknown_key' });
    const accepted = acceptKeySet(set2, old.keySet);
    if (!accepted.ok) throw new Error('rotation set was rejected');
    expect(verifySignedLicenseCheck({ signed, keySet: accepted.keySet, expected, now }).ok).toBe(true);
  });
});
