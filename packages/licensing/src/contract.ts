import assert from 'node:assert/strict';
import { acceptKeySet, signKeySet, type KeySet, type SignedKeySet } from './keyset.js';
import { EMPTY_MEMORY, evaluateLicense, type LicenseEvaluation, type VerifierMemory } from './evaluate.js';
import { createAccessResolver } from './resolver.js';
import { generateSigningKeyPair, signLicense } from './signing.js';
import { signLicenseCheck, verifySignedLicenseCheck, type LicenseCheckPayload } from './license-check.js';
import type { LicensePayload, Signer } from './types.js';

/**
 * Wires the clock-rollback cases to the product's own licence path. Without it they run against the library with an
 * in-memory store of its own (they then check the installed version only). With it they prove the PRODUCT keeps the
 * verifier memory between evaluations: a product that does not persist the memory it gets back fails them.
 */
export interface LicenseContractOptions {
  /** The product's real evaluation: load its stored memory, call `evaluateLicense`, store the memory it returns (when not INVALID). */
  evaluate?: (input: { envelope: unknown; installationId: string; keySet: KeySet; now: Date }) => LicenseEvaluation | Promise<LicenseEvaluation>;
  /** Empties the product's stored verifier memory (and licence record, if the product keeps one). Required with `evaluate`. */
  reset?: () => void | Promise<void>;
  /**
   * Simulates a process restart: drops everything the product holds in RAM, so the next `evaluate` must read the memory
   * from the product's durable store. Required with `evaluate`. A product that keeps the memory only in RAM fails.
   */
  restart?: () => void | Promise<void>;
}

/** The slice of a test runner the suite needs; Vitest's and Jest's `describe`/`it` fit as they are. */
export interface LicenseContractTestApi {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => void | Promise<void>): void;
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
export function runLicenseContract(t?: LicenseContractTestApi, options: LicenseContractOptions = {}): void {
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

    it('a trusted set past its optional expires_at refuses a licence (expired_keyset); a set without one is unaffected', () => {
      const ending: KeySet = { ...pinned, expires_at: '2026-03-20T00:00:00Z' };
      assert.equal(evalAt(baseLicense, ending, '2026-03-19T23:59:59Z').state, 'VALID');
      assert.deepEqual(evalAt(baseLicense, ending, '2026-03-20T00:00:00Z'), { state: 'INVALID', reason: 'expired_keyset' });
      assert.equal(evalAt(baseLicense, pinned, '2026-03-10T08:00:00Z').state, 'VALID');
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

  describe('local clock contract', () => {
    if (options.evaluate && !(options.reset && options.restart)) throw new Error('runLicenseContract: `evaluate` needs `reset` (an empty memory before each case) and `restart` (drop the RAM)');
    let own: VerifierMemory = { ...EMPTY_MEMORY };
    const evaluate = options.evaluate ?? (({ envelope, installationId, keySet, now }) => {
      const r = evaluateLicense({ envelope, installationId, keySet, memory: own, now });
      if (r.state !== 'INVALID') own = r.memory;
      return r;
    });
    const fresh = async () => {
      own = { ...EMPTY_MEMORY };
      await options.reset?.();
    };
    const lic = signLicense(licenseAt('2026-03-01T08:00:00Z', '2026-03-31T08:00:00Z', '2026-04-07T08:00:00Z'), root);
    // A licence issued after the first one (a renewal): its issued_at is signed proof of the real time.
    const renewed = signLicense(licenseAt('2026-03-20T12:00:00Z', '2026-04-19T12:00:00Z', '2026-04-26T12:00:00Z', { revision: 2 }), root);
    // Every evaluation is followed by a restart: only what the product stored durably survives.
    const at = async (now: string, envelope: unknown = lic) => {
      const r = await evaluate({ envelope, installationId: INSTALLATION, keySet: pinned, now: new Date(now) });
      await options.restart?.();
      return r;
    };
    const dead = (r: LicenseEvaluation) => r.state === 'INVALID' || r.state === 'EXPIRED';

    it('an expired licence does not come back when the clock is set back into its valid period', async () => {
      await fresh();
      assert.equal((await at('2026-03-20T08:00:00Z')).state, 'VALID');
      assert.equal((await at('2026-04-10T08:00:00Z')).state, 'EXPIRED');
      const back = await at('2026-03-25T08:00:00Z');
      assert.ok(dead(back), `a clock set back revived an expired licence (${back.state}): the product must store the memory evaluateLicense returns`);
    });

    it('grace does not come back after expiry', async () => {
      await fresh();
      assert.equal((await at('2026-04-01T08:00:00Z')).state, 'GRACE');
      assert.equal((await at('2026-04-10T08:00:00Z')).state, 'EXPIRED');
      assert.ok(dead(await at('2026-04-02T08:00:00Z')), 'grace came back after expiry');
    });

    it('the memory survives a restart, and a newer signed licence ends a watermark left by a wrong clock', async () => {
      await fresh();
      assert.equal((await at('2026-03-10T08:00:00Z')).state, 'VALID');
      assert.equal((await at('2026-03-25T08:00:00Z')).state, 'VALID'); // clock set far ahead
      const locked = await at('2026-03-20T12:30:00Z'); // put right: the watermark stands
      assert.deepEqual(locked, { state: 'INVALID', reason: 'clock_rollback' }, 'the clock watermark was not kept across a restart');
      const renewedAt = await at('2026-03-20T12:30:00Z', renewed);
      assert.equal(renewedAt.state, 'VALID', 'a newer signed licence must end the watermark: a store that merges by the larger value keeps it');
      assert.equal((await at('2026-03-20T12:31:00Z', renewed)).state, 'VALID');
    });

    it('an expired licence stays expired when the clock is put back by less than the tolerance', async () => {
      await fresh();
      assert.equal((await at('2026-04-10T08:00:00Z')).state, 'EXPIRED');
      assert.ok(dead(await at('2026-04-07T07:55:00Z')), 'a small clock rollback reopened the grace period');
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

  describe('signed licence check contract', () => {
    const NONCE = 'AbCdEfGhIjKlMnOp0123';
    const asked = { product: 'contract-product', clientId: 'client-contract', nonce: NONCE };
    const check = (o: Partial<LicenseCheckPayload> = {}): LicenseCheckPayload => ({
      type: 'license_check',
      product: 'contract-product',
      client_id: 'client-contract',
      installation_id: null,
      nonce: NONCE,
      result: 'active',
      subscription_status: 'active',
      modules: ['core', 'reports'],
      limits: { users: 5, rooms: null },
      current_period_end: '2026-03-31T08:00:00.000Z',
      grace_until: '2026-04-07T08:00:00.000Z',
      error_code: null,
      issued_at: '2026-03-10T08:00:00.000Z',
      expires_at: '2026-03-10T08:10:00.000Z',
      ...o,
    });
    const verifyAt = (signed: unknown, keySet: KeySet, now: string, expected: Partial<typeof asked> & { installationId?: string | null } = {}) =>
      verifySignedLicenseCheck({ signed, keySet, expected: { ...asked, ...expected }, now: new Date(now) });
    const T = '2026-03-10T08:01:00.000Z';
    const good = signLicenseCheck(check(), root);

    it('accepts a signed answer and returns the signed payload, not the unsigned fields', () => {
      const r = verifyAt(good, pinned, T);
      assert.ok(r.ok);
      assert.deepEqual(r.payload, check());
    });

    it('a trusted set past its optional expires_at refuses the answer (expired_keyset), at the instant and not before', () => {
      const ending: KeySet = { ...pinned, expires_at: '2026-03-10T08:02:00.000Z' };
      assert.ok(verifyAt(good, ending, '2026-03-10T08:01:59.999Z').ok);
      assert.deepEqual(verifyAt(good, ending, '2026-03-10T08:02:00.000Z'), { ok: false, reason: 'expired_keyset' });
      assert.ok(verifyAt(good, pinned, '2026-03-10T08:02:00.000Z').ok);
    });

    it('fails closed when `signed` is missing: no fallback to unsigned fields', () => {
      assert.deepEqual(verifyAt(undefined, pinned, T), { ok: false, reason: 'missing_signed' });
      assert.deepEqual(verifyAt(null, pinned, T), { ok: false, reason: 'missing_signed' });
    });

    it('rejects an answer changed after signing (modules, limits, period end)', () => {
      const small = signLicenseCheck(check({ modules: ['core'], limits: { users: 1 } }), root);
      const forge = (patch: Partial<LicenseCheckPayload>) => ({ ...small, payload: { ...small.payload, ...patch } });
      assert.deepEqual(verifyAt(forge({ modules: ['core', 'reports'] }), pinned, T), { ok: false, reason: 'bad_signature' });
      assert.deepEqual(verifyAt(forge({ limits: { users: 500 } }), pinned, T), { ok: false, reason: 'bad_signature' });
      assert.deepEqual(verifyAt(forge({ current_period_end: '2030-01-01T00:00:00.000Z' }), pinned, T), { ok: false, reason: 'bad_signature' });
    });

    it('rejects a licence or a key set presented as a check (signature reuse across types)', () => {
      const lic = baseLicense as unknown as { format: 1; key_id: string; payload: unknown; signature: string };
      assert.deepEqual(verifyAt(lic, pinned, T), { ok: false, reason: 'bad_format' });
      assert.deepEqual(verifyAt(set2, pinned, T), { ok: false, reason: 'bad_format' });
    });

    it('rejects an answer about another product, client or installation', () => {
      assert.deepEqual(verifyAt(good, pinned, T, { product: 'other' }), { ok: false, reason: 'wrong_product' });
      assert.deepEqual(verifyAt(good, pinned, T, { clientId: 'other' }), { ok: false, reason: 'wrong_client' });
      assert.deepEqual(verifyAt(good, pinned, T, { installationId: INSTALLATION }), { ok: false, reason: 'wrong_installation' });
      const forOne = signLicenseCheck(check({ installation_id: INSTALLATION }), root);
      assert.ok(verifyAt(forOne, pinned, T, { installationId: INSTALLATION }).ok);
      assert.deepEqual(verifyAt(forOne, pinned, T), { ok: false, reason: 'wrong_installation' });
    });

    it('rejects a replayed answer: the nonce must be the one just sent', () => {
      assert.deepEqual(verifyAt(good, pinned, T, { nonce: 'ZyXwVuTsRqPoNmLk9876' }), { ok: false, reason: 'wrong_nonce' });
      const noNonce = signLicenseCheck(check({ nonce: null }), root);
      assert.deepEqual(verifyAt(noNonce, pinned, T), { ok: false, reason: 'wrong_nonce' });
    });

    it('refuses to run without a valid request nonce', () => {
      assert.throws(() => verifyAt(good, pinned, T, { nonce: 'short' }), TypeError);
    });

    it('is valid until expires_at plus the 5 minute skew, and not before issued_at minus the skew', () => {
      assert.ok(verifyAt(good, pinned, '2026-03-10T08:14:59.999Z').ok);
      assert.deepEqual(verifyAt(good, pinned, '2026-03-10T08:15:00.000Z'), { ok: false, reason: 'expired' });
      assert.ok(verifyAt(good, pinned, '2026-03-10T08:00:00.000Z' ).ok);
      assert.ok(verifyAt(good, pinned, '2026-03-10T07:55:00.000Z').ok);
      assert.deepEqual(verifyAt(good, pinned, '2026-03-10T07:54:59.999Z'), { ok: false, reason: 'not_yet_valid' });
    });

    it('ok means genuine, not licensed: a signed suspended answer verifies and says so', () => {
      const suspended = signLicenseCheck(check({ result: 'suspended', subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null }), root);
      const r = verifyAt(suspended, pinned, T);
      assert.ok(r.ok);
      assert.equal(r.payload.result, 'suspended');
      assert.deepEqual(r.payload.modules, []);
    });

    it('the signer refuses a contradictory answer (each rule between fields)', () => {
      const none = { result: 'none' as const, subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null };
      assert.doesNotThrow(() => signLicenseCheck(check(none), root));
      const contradictions: Partial<LicenseCheckPayload>[] = [
        { modules: ['core'] }, // modules on a non-active answer
        { limits: { users: 1 } }, // limits on a non-active answer
        { subscription_status: 'active' }, // status on a non-active answer
        { current_period_end: '2026-03-31T08:00:00.000Z' }, // dates on a none answer
        { grace_until: '2026-04-07T08:00:00.000Z' },
        { error_code: 'drift' }, // error code without result error
        { result: 'maybe' as never }, // unknown result, everything else valid
      ];
      for (const c of contradictions) assert.throws(() => signLicenseCheck(check({ ...none, ...c }), root), TypeError);
      assert.throws(() => signLicenseCheck(check({ subscription_status: null }), root), TypeError); // active without a status
      assert.throws(() => signLicenseCheck(check({ current_period_end: null }), root), TypeError); // active without dates
      assert.throws(() => signLicenseCheck(check({ ...none, result: 'error', error_code: null }), root), TypeError); // error without a code
    });

    it('honours the skew the caller sets, and refuses a clock or skew that would turn the time checks off', () => {
      const run = (now: Date, skewMs?: number) =>
        verifySignedLicenseCheck({ signed: good, keySet: pinned, expected: asked, now, skewMs });
      assert.deepEqual(run(new Date('2026-03-10T08:10:00.000Z'), 0), { ok: false, reason: 'expired' });
      assert.ok(run(new Date('2026-03-10T08:09:59.999Z'), 0).ok);
      assert.deepEqual(run(new Date('2026-03-10T07:59:59.999Z'), 0), { ok: false, reason: 'not_yet_valid' });
      assert.throws(() => run(new Date(NaN)), TypeError);
      for (const bad of [NaN, Infinity, -1, 300_001, Number.MAX_SAFE_INTEGER]) assert.throws(() => run(new Date(T), bad), TypeError);
    });

    it('the signer refuses an answer that lives longer than 10 minutes', () => {
      assert.throws(() => signLicenseCheck(check({ expires_at: '2026-03-10T08:10:00.001Z' }), root), TypeError);
    });

    it('after a rotation the new key is unknown until the key set is taken, then accepted', () => {
      const byKey2 = signLicenseCheck(check({ issued_at: '2026-06-02T08:00:00.000Z', expires_at: '2026-06-02T08:10:00.000Z' }), key2);
      const t = '2026-06-02T08:01:00.000Z';
      assert.deepEqual(verifyAt(byKey2, pinned, t), { ok: false, reason: 'unknown_key' });
      assert.ok(verifyAt(byKey2, accepted2(), t).ok);
    });

    it('a retired key cannot vouch for an answer stamped after its retirement', () => {
      const late = signLicenseCheck(check({ issued_at: '2026-06-20T08:00:00.000Z', expires_at: '2026-06-20T08:10:00.000Z' }), root);
      assert.deepEqual(verifyAt(late, accepted2(), '2026-06-20T08:01:00.000Z'), { ok: false, reason: 'unknown_key' });
    });

    it('rejects an envelope of another format version', () => {
      assert.deepEqual(verifyAt({ ...good, format: 2 }, pinned, T), { ok: false, reason: 'bad_format' });
    });

    it('a key retired minutes ago still vouches for an answer it signed inside its window', () => {
      const edge = signLicenseCheck(check({ issued_at: '2026-06-14T23:58:00.000Z', expires_at: '2026-06-15T00:08:00.000Z' }), root);
      assert.ok(verifyAt(edge, accepted2(), '2026-06-15T00:02:00.000Z').ok);
    });

    it('a key dropped from the accepted set is revoked for checks too', () => {
      const early = signLicenseCheck(check({ issued_at: '2026-06-02T08:00:00.000Z', expires_at: '2026-06-02T08:10:00.000Z' }), root);
      const t = '2026-06-02T08:01:00.000Z';
      assert.ok(verifyAt(early, accepted2(), t).ok);
      const revoked = acceptKeySet(set3, accepted2());
      assert.ok(revoked.ok);
      assert.deepEqual(verifyAt(early, revoked.keySet, t), { ok: false, reason: 'unknown_key' });
    });

    it('an answer signed with another secret under a trusted key_id is rejected', () => {
      const forged = signLicenseCheck(check(), outsider);
      assert.deepEqual(verifyAt(forged, pinned, T), { ok: false, reason: 'bad_signature' });
    });
  });
}
