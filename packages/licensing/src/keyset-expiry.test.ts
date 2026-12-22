import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY,
  acceptKeySet,
  checkLicense,
  evaluateLicense,
  generateSigningKeyPair,
  signKeySet,
  signLicense,
  signLicenseCheck,
  verifySignedLicenseCheck,
  walkKeyChain,
  type KeySet,
  type LicenseCheckPayload,
} from './index.js';
import { decide } from './adapter.js';
import { keySetExpired } from './keyset.js';
import { signPayload } from './signing.js';

const NONCE = 'AbCdEfGhIjKlMnOp0123';
const k = generateSigningKeyPair();
const signer = { keyId: 'k1', privateKeyPem: k.privateKeyPem };
const key = { key_id: 'k1', public_key: k.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null };
const root: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [key] };
const at = (s: string) => new Date(s);
const set = (issued_at: string, expires_at?: string) =>
  signKeySet({ type: 'keyset', issued_at, keys: [key], ...(expires_at === undefined ? {} : { expires_at }) }, signer);

describe('keyset expires_at: acceptKeySet', () => {
  it('without expires_at nothing changes, with or without a clock', () => {
    const s = set('2026-02-01T00:00:00Z');
    expect(acceptKeySet(s, root)).toStrictEqual({ ok: true, keySet: { issued_at: '2026-02-01T00:00:00Z', keys: [key] } }); // no expires_at key at all
    expect(acceptKeySet(s, root, at('2099-01-01T00:00:00Z'))).toEqual({ ok: true, keySet: { issued_at: '2026-02-01T00:00:00Z', keys: [key] } });
  });
  it('carries expires_at into the accepted set', () => {
    const r = acceptKeySet(set('2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z'), root);
    expect(r).toEqual({ ok: true, keySet: { issued_at: '2026-02-01T00:00:00Z', keys: [key], expires_at: '2026-03-01T00:00:00Z' } });
  });
  it('with a clock: expires_at is exclusive (at the instant it is expired, one ms before it is not)', () => {
    const s = set('2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z');
    expect(acceptKeySet(s, root, at('2026-02-28T23:59:59.999Z')).ok).toBe(true);
    expect(acceptKeySet(s, root, at('2026-03-01T00:00:00Z'))).toEqual({ ok: false, reason: 'expired_keyset' });
  });
  it('without a clock an expired set is accepted (chains are walked old to new)', () => {
    expect(acceptKeySet(set('2026-02-01T00:00:00Z', '2026-02-02T00:00:00Z'), root).ok).toBe(true);
  });
  it('the signature is checked before the expiry (a forged set is bad_signature, not expired)', () => {
    const s = set('2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z');
    // Forged to an earlier end than the signed one: with the clock past the forged value, a check that read
    // the expiry first would answer expired_keyset.
    const forged = { ...s, payload: { ...s.payload, expires_at: '2026-02-15T00:00:00Z' } };
    expect(acceptKeySet(forged, root, at('2027-06-01T00:00:00Z'))).toEqual({ ok: false, reason: 'bad_signature' });
    expect(acceptKeySet(s, root, at('2027-06-01T00:00:00Z'))).toEqual({ ok: false, reason: 'expired_keyset' });
  });
  it('an expired TRUSTED set can still accept its successor', () => {
    const trusted: KeySet = { ...root, expires_at: '2026-01-15T00:00:00Z' };
    expect(acceptKeySet(set('2026-02-01T00:00:00Z'), trusted, at('2026-02-01T00:00:00Z')).ok).toBe(true);
  });
  it('a bad clock throws', () => {
    expect(() => acceptKeySet(set('2026-02-01T00:00:00Z'), root, new Date('x'))).toThrow(TypeError);
  });
  it('expires_at must be a UTC timestamp after issued_at (sign and accept both refuse)', () => {
    for (const bad of ['2026-02-01T00:00:00Z', '2026-01-01T00:00:00Z', 'garbage', '2026-03-01']) {
      expect(() => set('2026-02-01T00:00:00Z', bad)).toThrow(TypeError);
    }
    // Correctly signed over the bad value, so the refusal can only come from the format check.
    for (const bad of [null, 5, '', '2026-02-01T00:00:00Z', '2026-01-31T00:00:00Z', 'garbage']) {
      const payload = { type: 'keyset', issued_at: '2026-02-01T00:00:00Z', keys: [key], expires_at: bad };
      expect(acceptKeySet(signPayload(payload, signer), root)).toEqual({ ok: false, reason: 'bad_format' });
    }
  });
});

describe('keyset expires_at: verifiers', () => {
  const check: LicenseCheckPayload = {
    type: 'license_check', product: 'hotel', client_id: 'c-1', installation_id: null, nonce: NONCE, result: 'active',
    subscription_status: 'active', modules: ['pos'], limits: {}, current_period_end: '2026-12-31T00:00:00.000Z',
    grace_until: '2027-01-07T00:00:00.000Z', error_code: null, issued_at: '2026-12-21T10:00:00.000Z', expires_at: '2026-12-21T10:10:00.000Z',
  };
  const signed = signLicenseCheck(check, signer);
  const expected = { product: 'hotel', clientId: 'c-1', nonce: NONCE };
  const run = (ks: KeySet, now: string) => verifySignedLicenseCheck({ signed, keySet: ks, expected, now: at(now) });

  it('a check answer is refused as expired_keyset once the trusted set is past its end, and ok before', () => {
    const ks: KeySet = { ...root, expires_at: '2026-12-21T10:02:00.000Z' };
    expect(run(ks, '2026-12-21T10:01:59.999Z').ok).toBe(true);
    expect(run(ks, '2026-12-21T10:02:00.000Z')).toEqual({ ok: false, reason: 'expired_keyset' });
  });
  it('a set without expires_at is unaffected', () => {
    expect(run(root, '2026-12-21T10:01:00Z').ok).toBe(true);
  });
  it('a malformed stored expires_at fails closed', () => {
    for (const bad of ['garbage', '', 5 as unknown as string]) {
      expect(run({ ...root, expires_at: bad }, '2026-12-21T10:01:00Z')).toEqual({ ok: false, reason: 'expired_keyset' });
    }
    expect(keySetExpired({ ...root, expires_at: 'garbage' }, 0)).toBe(true);
  });
  it('a licence is INVALID/expired_keyset past the end of the set', () => {
    const lic = signLicense({
      type: 'license', license_id: 'l-1', revision: 1, client_id: 'c-1', product: 'hotel', installation_id: 'i-1',
      subscription_status: 'active', modules: ['core'], limits: {}, issued_at: '2026-03-01T00:00:00Z',
      valid_until: '2026-04-01T00:00:00Z', grace_until: '2026-04-08T00:00:00Z', expiry_mode: 'hard_lock', claims: {},
    }, signer);
    const ks: KeySet = { ...root, expires_at: '2026-03-10T00:00:00Z' };
    const ev = (now: string) => evaluateLicense({ envelope: lic, installationId: 'i-1', keySet: ks, memory: EMPTY_MEMORY, now: at(now) });
    expect(ev('2026-03-09T23:59:59Z').state).toBe('VALID');
    expect(ev('2026-03-10T00:00:00Z')).toEqual({ state: 'INVALID', reason: 'expired_keyset' });
  });
  it('the adapter holds with an alarm on expired_keyset, and without one when the key source failed', () => {
    const base = { state: 'rejected', reason: 'expired_keyset', keySet: root } as const;
    expect(decide({ ...base, detail: 'expired_keyset' })).toEqual({ action: 'hold', alarm: true });
    expect(decide({ ...base, detail: 'fetch_failed' })).toEqual({ action: 'hold', alarm: false });
  });
});

describe('keyset expires_at: checkLicense refetches an expired set', () => {
  const check: LicenseCheckPayload = {
    type: 'license_check', product: 'hotel', client_id: 'c-1', installation_id: null, nonce: 'x', result: 'active',
    subscription_status: 'active', modules: ['pos'], limits: {}, current_period_end: '2026-12-31T00:00:00.000Z',
    grace_until: '2027-01-07T00:00:00.000Z', error_code: null, issued_at: '2026-12-21T10:00:00.000Z', expires_at: '2026-12-21T10:10:00.000Z',
  };
  const now = () => at('2026-12-21T10:01:00Z');
  const expired: KeySet = { ...root, expires_at: '2026-12-01T00:00:00Z' };
  const request = async (body: { nonce: string }) => ({ signed: signLicenseCheck({ ...check, nonce: body.nonce }, signer) });

  it('fetches the newer set, accepts it and answers active', async () => {
    const newer = set('2026-12-10T00:00:00Z', '2027-06-01T00:00:00Z');
    const o = await checkLicense({ request, keySet: expired, product: 'hotel', clientId: 'c-1', now, fetchKeys: async () => ({ keySets: [newer] }) });
    expect(o.state).toBe('active');
    expect(o.keySet.expires_at).toBe('2027-06-01T00:00:00Z');
  });
  it('without a newer set it stays rejected as expired_keyset (alarm), and fetch_failed when the source fails', async () => {
    const same = await checkLicense({ request, keySet: expired, product: 'hotel', clientId: 'c-1', now, fetchKeys: async () => ({ keySets: [] }) });
    expect(same).toMatchObject({ state: 'rejected', reason: 'expired_keyset', detail: 'expired_keyset' });
    const failed = await checkLicense({ request, keySet: expired, product: 'hotel', clientId: 'c-1', now, fetchKeys: async () => { throw new Error('down'); } });
    expect(failed).toMatchObject({ state: 'rejected', reason: 'expired_keyset', detail: 'fetch_failed' });
  });
  it('a chain whose middle set is already expired still walks to the current one', async () => {
    const a = set('2026-12-02T00:00:00Z', '2026-12-03T00:00:00Z');
    const b = set('2026-12-10T00:00:00Z', '2027-06-01T00:00:00Z');
    const w = await walkKeyChain({ start: expired, fetchSince: async () => ({ keySets: [a, b] }) });
    expect(w.accepted).toHaveLength(2);
    expect(w.trusted.expires_at).toBe('2027-06-01T00:00:00Z');
  });
});
