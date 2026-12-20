import assert from 'node:assert/strict';
import { acceptKeySet, signKeySet, type KeySet, type SignedKeySet } from './keyset.js';
import { EMPTY_MEMORY, evaluateLicense } from './evaluate.js';
import { createAccessResolver } from './resolver.js';
import { generateSigningKeyPair, signLicense } from './signing.js';
import type { LicensePayload, Signer } from './types.js';

/** The slice of a test runner the suite needs; Vitest's and Jest's `describe`/`it` fit as they are. */
export interface LicenseContractTestApi {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => void): void;
}

const INSTALLATION = 'inst-contract';
const SAFE_ACTION = 'checkout';

function newKey(keyId: string): Signer & { publicKey: string } {
  const { publicKey, privateKeyPem } = generateSigningKeyPair();
  return { keyId, privateKeyPem, publicKey };
}

function licenseAt(issued: string, validUntil: string, graceUntil: string, o: Partial<LicensePayload> = {}): LicensePayload {
  return {
    type: 'license',
    license_id: 'lic-contract',
    revision: 1,
    client_id: 'client-contract',
    product: 'contract-product',
    installation_id: INSTALLATION,
    subscription_status: 'active',
    modules: ['core', 'reports'],
    limits: { users: 5, rooms: null },
    issued_at: issued,
    valid_until: validUntil,
    grace_until: graceUntil,
    expiry_mode: 'hard_lock',
    claims: {},
    ...o,
  };
}

/**
 * Registers the licence contract every product that verifies licences must keep: signed licence,
 * key-chain signature check, modules and limits, expiry, grace, hard lock, key rotation and key
 * revocation. It drives only the package's public API with keys it generates itself, so it checks
 * the library version a product has installed, not the product's own wiring. Each case fails when
 * the one check it covers is removed; the mutations are listed in the package README.
 *
 * Asserts with node:assert and takes `describe`/`it` from the caller (default: the runner's globals).
 */
export function runLicenseContract(t?: LicenseContractTestApi): void {
  const g = globalThis as unknown as Partial<LicenseContractTestApi>;
  const describe = t?.describe ?? g.describe;
  const it = t?.it ?? g.it;
  if (!describe || !it) throw new Error('runLicenseContract needs describe/it globals or an explicit `t`');

  // Trust chain. root is pinned, key2 is introduced by root, key3 by key2; each step retires or drops the signer.
  const root = newKey('root');
  const key2 = newKey('key2');
  const key3 = newKey('key3');
  const outsider = newKey('root'); // same key_id as the pinned key, different secret

  const pinned: KeySet = {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [{ key_id: 'root', public_key: root.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }],
  };
  const set2: SignedKeySet = signKeySet(
    {
      type: 'keyset',
      issued_at: '2026-06-01T00:00:00Z',
      keys: [
        { key_id: 'root', public_key: root.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: '2026-06-15T00:00:00Z' },
        { key_id: 'key2', public_key: key2.publicKey, active_from: '2026-06-01T00:00:00Z', active_until: null },
      ],
    },
    root,
  );
  const set3: SignedKeySet = signKeySet(
    {
      type: 'keyset',
      issued_at: '2026-08-01T00:00:00Z',
      keys: [{ key_id: 'key2', public_key: key2.publicKey, active_from: '2026-06-01T00:00:00Z', active_until: null }],
    },
    key2,
  );

  const accepted2 = (): KeySet => {
    const r = acceptKeySet(set2, pinned);
    assert.ok(r.ok, 'rotation set signed by the pinned key must be accepted');
    return r.keySet;
  };

  const evalAt = (envelope: unknown, keySet: KeySet, now: string, memory = EMPTY_MEMORY) =>
    evaluateLicense({ envelope, installationId: INSTALLATION, keySet, memory, now: new Date(now) });

  const baseLicense = signLicense(
    licenseAt('2026-03-01T08:00:00Z', '2026-03-31T08:00:00Z', '2026-04-07T08:00:00Z'),
    root,
  );

  describe('licence contract', () => {
    it('a signed licence is VALID and carries its modules and limits', () => {
      const r = evalAt(baseLicense, pinned, '2026-03-10T08:00:00Z');
      assert.equal(r.state, 'VALID');
      assert.ok('payload' in r);
      assert.deepEqual(r.payload.modules, ['core', 'reports']);
      assert.deepEqual(r.payload.limits, { users: 5, rooms: null });
    });

    it('rejects a licence whose payload was changed after signing', () => {
      const forged = { ...baseLicense, payload: { ...baseLicense.payload, modules: ['core', 'reports', 'admin'] } };
      assert.deepEqual(evalAt(forged, pinned, '2026-03-10T08:00:00Z'), { state: 'INVALID', reason: 'bad_signature' });
    });

    it('rejects a licence signed by another secret under a trusted key_id', () => {
      const forged = signLicense(baseLicense.payload, outsider);
      assert.deepEqual(evalAt(forged, pinned, '2026-03-10T08:00:00Z'), { state: 'INVALID', reason: 'bad_signature' });
    });

    it('rejects a licence signed by a key the trusted set does not list', () => {
      const unknown = signLicense(baseLicense.payload, key2);
      assert.deepEqual(evalAt(unknown, pinned, '2026-03-10T08:00:00Z'), { state: 'INVALID', reason: 'unknown_key' });
    });

    it('rejects a licence issued to another installation', () => {
      const other = signLicense({ ...baseLicense.payload, installation_id: 'inst-other' }, root);
      assert.deepEqual(evalAt(other, pinned, '2026-03-10T08:00:00Z'), { state: 'INVALID', reason: 'wrong_installation' });
    });

    it('rejects a licence older than one already seen (revision rollback)', () => {
      const r2 = signLicense({ ...baseLicense.payload, revision: 2 }, root);
      const first = evalAt(r2, pinned, '2026-03-10T08:00:00Z');
      assert.ok('memory' in first);
      assert.deepEqual(evalAt(baseLicense, pinned, '2026-03-10T08:00:00Z', first.memory), {
        state: 'INVALID',
        reason: 'stale_revision',
      });
    });

    it('rejects a clock set back before the last trusted server time', () => {
      const memory = { ...EMPTY_MEMORY, lastServerTime: '2026-03-20T08:00:00Z' };
      assert.deepEqual(evalAt(baseLicense, pinned, '2026-03-10T08:00:00Z', memory), {
        state: 'INVALID',
        reason: 'clock_rollback',
      });
    });

    it('rejects a licence whose lease is longer than the allowed span', () => {
      const long = signLicense(licenseAt('2026-03-01T08:00:00Z', '2026-09-01T08:00:00Z', '2026-09-08T08:00:00Z'), root);
      assert.deepEqual(evalAt(long, pinned, '2026-03-10T08:00:00Z'), { state: 'INVALID', reason: 'bad_dates' });
    });

    it('allows a licensed module and refuses one that was not bought', () => {
      const resolve = createAccessResolver({ safeModeAllowed: new Set([SAFE_ACTION]) });
      const ev = evalAt(baseLicense, pinned, '2026-03-10T08:00:00Z');
      assert.deepEqual(resolve(ev, { module: 'core', action: 'open' }), { allowed: true, reason: 'ok' });
      assert.deepEqual(resolve(ev, { module: 'payroll', action: 'open' }), { allowed: false, reason: 'module_not_licensed' });
    });

    it('an invalid licence grants nothing', () => {
      const resolve = createAccessResolver({ safeModeAllowed: new Set([SAFE_ACTION]) });
      const ev = evalAt({ format: 1 }, pinned, '2026-03-10T08:00:00Z');
      assert.deepEqual(resolve(ev, { module: 'core', action: SAFE_ACTION }), { allowed: false, reason: 'invalid_license' });
    });

    it('expiry: VALID until valid_until, GRACE until grace_until, EXPIRED after', () => {
      assert.equal(evalAt(baseLicense, pinned, '2026-03-31T08:00:00Z').state, 'VALID');
      assert.equal(evalAt(baseLicense, pinned, '2026-03-31T08:00:01Z').state, 'GRACE');
      assert.equal(evalAt(baseLicense, pinned, '2026-04-07T08:00:00Z').state, 'GRACE');
      assert.equal(evalAt(baseLicense, pinned, '2026-04-07T08:00:01Z').state, 'EXPIRED');
    });

    it('grace keeps access and says so', () => {
      const resolve = createAccessResolver({ safeModeAllowed: new Set() });
      const ev = evalAt(baseLicense, pinned, '2026-04-02T08:00:00Z');
      assert.deepEqual(resolve(ev, { module: 'core', action: 'open' }), { allowed: true, reason: 'grace' });
    });

    it('hard lock: an expired licence denies every action, the safe one included', () => {
      const resolve = createAccessResolver({ safeModeAllowed: new Set([SAFE_ACTION]) });
      const ev = evalAt(baseLicense, pinned, '2026-04-10T08:00:00Z');
      assert.equal(ev.state, 'EXPIRED');
      assert.deepEqual(resolve(ev, { module: 'core', action: SAFE_ACTION }), { allowed: false, reason: 'expired_hard_lock' });
      assert.deepEqual(resolve(ev, { module: 'core', action: 'open' }), { allowed: false, reason: 'expired_hard_lock' });
    });

    it('safe mode: an expired licence allows only the product-listed actions, and only for bought modules', () => {
      const safe = signLicense({ ...baseLicense.payload, expiry_mode: 'safe_mode' }, root);
      const resolve = createAccessResolver({ safeModeAllowed: new Set([SAFE_ACTION]) });
      const ev = evalAt(safe, pinned, '2026-04-10T08:00:00Z');
      assert.deepEqual(resolve(ev, { module: 'core', action: SAFE_ACTION }), { allowed: true, reason: 'safe_mode_allowed' });
      assert.deepEqual(resolve(ev, { module: 'core', action: 'open' }), { allowed: false, reason: 'safe_mode_blocked' });
      assert.deepEqual(resolve(ev, { module: 'payroll', action: SAFE_ACTION }), { allowed: false, reason: 'module_not_licensed' });
    });

    it('a suspended or cancelled subscription is EXPIRED inside the paid term', () => {
      for (const status of ['suspended', 'cancelled'] as const) {
        const lic = signLicense({ ...baseLicense.payload, subscription_status: status }, root);
        assert.equal(evalAt(lic, pinned, '2026-03-10T08:00:00Z').state, 'EXPIRED', status);
      }
    });
  });

  describe('key rotation contract', () => {
    const issuedByRoot = signLicense(licenseAt('2026-05-15T08:00:00Z', '2026-07-14T08:00:00Z', '2026-07-21T08:00:00Z'), root);
    const issuedByKey2 = signLicense(licenseAt('2026-07-01T08:00:00Z', '2026-07-31T08:00:00Z', '2026-08-07T08:00:00Z'), key2);

    it('accepts a set signed by the open-ended pinned key; its new key then verifies licences', () => {
      const keySet = accepted2();
      assert.equal(evalAt(issuedByKey2, keySet, '2026-07-02T08:00:00Z').state, 'VALID');
    });

    it('the new key is unknown before the rotation set is accepted', () => {
      assert.deepEqual(evalAt(issuedByKey2, pinned, '2026-07-02T08:00:00Z'), { state: 'INVALID', reason: 'unknown_key' });
    });

    it('a retired key still validates licences issued inside its window', () => {
      assert.equal(evalAt(issuedByRoot, accepted2(), '2026-07-02T08:00:00Z').state, 'VALID');
    });

    it('a retired key cannot validate a licence stamped after its retirement', () => {
      const late = signLicense(licenseAt('2026-07-01T08:00:00Z', '2026-07-31T08:00:00Z', '2026-08-07T08:00:00Z'), root);
      assert.deepEqual(evalAt(late, accepted2(), '2026-07-02T08:00:00Z'), { state: 'INVALID', reason: 'unknown_key' });
    });

    it('a key cannot validate a licence stamped before its active_from', () => {
      const early = signLicense(licenseAt('2026-05-01T08:00:00Z', '2026-05-31T08:00:00Z', '2026-06-07T08:00:00Z'), key2);
      assert.deepEqual(evalAt(early, accepted2(), '2026-05-10T08:00:00Z'), { state: 'INVALID', reason: 'unknown_key' });
    });

    it('rejects a key set signed by a key the trusted set does not list', () => {
      const bad = signKeySet({ ...set2.payload }, key3);
      assert.deepEqual(acceptKeySet(bad, pinned), { ok: false, reason: 'unknown_key' });
    });

    it('rejects a key set whose payload was changed after signing', () => {
      const tampered = { ...set2, payload: { ...set2.payload, keys: [...set2.payload.keys, { key_id: 'evil', public_key: outsider.publicKey, active_from: '2026-06-01T00:00:00Z', active_until: null }] } };
      assert.deepEqual(acceptKeySet(tampered, pinned), { ok: false, reason: 'bad_signature' });
    });

    it('rejects a retired key as the signer of the next set', () => {
      const viaRetired = signKeySet({ ...set3.payload, issued_at: '2026-06-10T00:00:00Z' }, root);
      assert.deepEqual(acceptKeySet(viaRetired, accepted2()), { ok: false, reason: 'unknown_key' });
    });

    it('rejects an older or equal set (rollback of trust)', () => {
      const trusted = acceptKeySet(set3, accepted2());
      assert.ok(trusted.ok);
      const older = signKeySet({ ...set3.payload, issued_at: '2026-07-15T00:00:00Z' }, key2);
      assert.deepEqual(acceptKeySet(older, trusted.keySet), { ok: false, reason: 'stale_keyset' });
      assert.deepEqual(acceptKeySet(set3, trusted.keySet), { ok: false, reason: 'stale_keyset' });
    });

    it('a key dropped from the accepted set is revoked: licences issued in its window stop validating', () => {
      const keySet = accepted2();
      assert.equal(evalAt(issuedByRoot, keySet, '2026-07-02T08:00:00Z').state, 'VALID');
      const revoked = acceptKeySet(set3, keySet);
      assert.ok(revoked.ok, 'the second link of the chain (key2 signs set 3) must be accepted');
      assert.deepEqual(evalAt(issuedByRoot, revoked.keySet, '2026-07-02T08:00:00Z'), { state: 'INVALID', reason: 'unknown_key' });
      assert.equal(evalAt(issuedByKey2, revoked.keySet, '2026-07-02T08:00:00Z').state, 'VALID');
    });
  });
}
