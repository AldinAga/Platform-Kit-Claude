import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EMPTY_MEMORY,
  acceptKeySet,
  evaluateLicense,
  signKeySet,
  verifySignedLicenseCheck,
  type LicenseCheckPayload,
  type LicenseCheckRejection,
  type InvalidReason,
  type KeySet,
  type KeySetRejection,
  type PublicKeyEntry,
  type LicensePayload,
  type LicenseState,
  type Signer,
  type VerifierMemory,
} from '../src/index.js';
// Internal on purpose: several cases are licences signLicense would refuse to sign,
// and they still need a valid signature so the verifier rule under test is reached.
import { signPayload } from '../src/signing.js';

export interface VectorCase {
  name: string;
  envelope: unknown;
  input: { installation_id: string; memory: VerifierMemory; now: string };
  expect: { state: LicenseState; reason?: InvalidReason };
  /** When present, the trusted set for this case instead of the file's `trusted_keys`. */
  trusted_keys?: KeySet;
}

export interface VectorFile {
  format: 1;
  warning: string;
  trusted_keys: KeySet;
  cases: VectorCase[];
}

export type KeySetVectorExpect =
  | { ok: true; key_set: KeySet }
  | { ok: false; reason: KeySetRejection };

export interface KeySetVectorCase {
  name: string;
  trusted: KeySet;
  signed: unknown;
  /** When present, the clock passed as the third argument of acceptKeySet; absent: no clock (no expiry check). */
  now?: string;
  expect: KeySetVectorExpect;
}

export interface KeySetVectorFile {
  format: 1;
  warning: string;
  cases: KeySetVectorCase[];
}

const KEY_ID = 'test-vector-key';
const KEY_ID_2 = 'test-vector-key-2';
// Ed25519 signatures are deterministic, so these fixed seeds make every
// regeneration byte-identical; that is what lets a test compare the committed
// file against a fresh build. The keys are public knowledge and test-only.
const SEED = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const SEED_2 = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 32));
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function testKey(keyId = KEY_ID, seed = SEED): { signer: Signer; publicKey: string } {
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, seed]);
  const body = der.toString('base64').match(/.{1,64}/g)!.join('\n');
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
  const x = createPublicKey(createPrivateKey(privateKeyPem)).export({ format: 'jwk' }).x;
  if (!x) throw new Error('test key has no public x');
  return { signer: { keyId, privateKeyPem }, publicKey: x };
}

const INSTALLATION = 'inst-1';

const BASE: LicensePayload = {
  type: 'license',
  license_id: 'lic-1',
  revision: 1,
  client_id: 'c-1',
  product: 'hotel',
  installation_id: INSTALLATION,
  subscription_status: 'active',
  modules: ['hotel.core'],
  limits: { rooms: 40, users: null },
  issued_at: '2026-10-10T08:00:00Z',
  valid_until: '2026-11-09T08:00:00Z',
  grace_until: '2026-11-16T08:00:00Z',
  expiry_mode: 'safe_mode',
  claims: { property_name: 'Vila Lipa' },
};

export function buildVectors(): VectorFile {
  const { signer, publicKey } = testKey();
  const issue = (overrides: Partial<LicensePayload> = {}) =>
    signPayload({ ...BASE, ...overrides }, signer);

  const cases: VectorCase[] = [];
  const add = (
    name: string,
    envelope: unknown,
    now: string,
    expected: VectorCase['expect'],
    extra: { installation_id?: string; memory?: VerifierMemory; trusted_keys?: KeySet } = {}
  ): void => {
    cases.push({
      name,
      envelope,
      input: {
        installation_id: extra.installation_id ?? INSTALLATION,
        memory: extra.memory ?? { ...EMPTY_MEMORY },
        now,
      },
      expect: expected,
      ...(extra.trusted_keys === undefined ? {} : { trusted_keys: extra.trusted_keys }),
    });
  };

  add('valid', issue(), '2026-10-15T00:00:00Z', { state: 'VALID' });
  add('boundary_valid_until', issue(), BASE.valid_until, { state: 'VALID' });
  add('grace', issue(), '2026-11-12T00:00:00Z', { state: 'GRACE' });
  add('boundary_grace_until', issue(), BASE.grace_until, { state: 'GRACE' });
  add('expired_hard_lock', issue({ expiry_mode: 'hard_lock' }), '2026-11-20T00:00:00Z', {
    state: 'EXPIRED',
  });
  add('expired_safe_mode', issue({ expiry_mode: 'safe_mode' }), '2026-11-20T00:00:00Z', {
    state: 'EXPIRED',
  });
  add('suspended_is_expired', issue({ subscription_status: 'suspended' }), '2026-10-15T00:00:00Z', {
    state: 'EXPIRED',
  });
  add('cancelled_is_expired', issue({ subscription_status: 'cancelled' }), '2026-10-15T00:00:00Z', {
    state: 'EXPIRED',
  });
  // What the hub signs for a product that is not safe_mode: no rights at all.
  add(
    'suspended_hard_lock_no_modules',
    issue({ subscription_status: 'suspended', expiry_mode: 'hard_lock', modules: [], limits: {} }),
    '2026-10-15T00:00:00Z',
    { state: 'EXPIRED' }
  );
  add(
    'cancelled_hard_lock_no_modules',
    issue({ subscription_status: 'cancelled', expiry_mode: 'hard_lock', modules: [], limits: {} }),
    '2026-10-15T00:00:00Z',
    { state: 'EXPIRED' }
  );
  // Unknown fields are signed like any other, so this proves a verifier ignores
  // them rather than rejecting the licence or dropping them before verifying.
  add(
    'unknown_fields_and_modules',
    issue({
      modules: ['hotel.core', 'future.module'],
      extra_field: { nested: [1, 2, 3] },
    } as Partial<LicensePayload>),
    '2026-10-15T00:00:00Z',
    { state: 'VALID' }
  );
  add(
    'diacritics_in_claims',
    issue({ claims: { naziv: 'Ćevapdžinica Đurđa — Šabac' } }),
    '2026-10-15T00:00:00Z',
    { state: 'VALID' }
  );
  // JCS sorts member names by UTF-16 code units. A port that sorts by code point
  // puts U+FFFF before U+1F600 (whose UTF-16 form starts 0xD83D) and computes
  // different bytes, so this valid licence comes out bad_signature there.
  add(
    'claims_utf16_sort_order',
    issue({ claims: { '\uFFFF': 'bmp', '😀': 'astral' } }),
    '2026-10-15T00:00:00Z',
    { state: 'VALID' }
  );

  add('bad_format_version', { ...issue(), format: 2 }, '2026-10-15T00:00:00Z', {
    state: 'INVALID',
    reason: 'bad_format',
  });
  // A non-integer revision would poison the verifier's persisted memory, so it is
  // rejected as a format error before anything is stored.
  add('fractional_revision', issue({ revision: 1.5 }), '2026-10-15T00:00:00Z', {
    state: 'INVALID',
    reason: 'bad_format',
  });
  add('unknown_key', { ...issue(), key_id: 'some-other-key' }, '2026-10-15T00:00:00Z', {
    state: 'INVALID',
    reason: 'unknown_key',
  });
  // Valid signature, but the key was not yet active at the licence's issued_at.
  add(
    'key_not_yet_active',
    issue({ issued_at: '2025-12-31T00:00:00Z' }),
    '2026-10-15T00:00:00Z',
    { state: 'INVALID', reason: 'unknown_key' }
  );
  const signed = issue();
  add(
    'bad_signature',
    { ...signed, payload: { ...signed.payload, modules: ['hotel.core', 'hotel.channels'] } },
    '2026-10-15T00:00:00Z',
    { state: 'INVALID', reason: 'bad_signature' }
  );
  add('wrong_installation', issue(), '2026-10-15T00:00:00Z', {
    state: 'INVALID',
    reason: 'wrong_installation',
  }, { installation_id: 'inst-2' });
  add(
    'stale_revision',
    issue({ revision: 3 }),
    '2026-10-15T00:00:00Z',
    { state: 'INVALID', reason: 'stale_revision' },
    { memory: { ...EMPTY_MEMORY, highestRevision: 5 } }
  );
  add('bad_dates', issue({ grace_until: '2026-11-01T00:00:00Z' }), '2026-10-15T00:00:00Z', {
    state: 'INVALID',
    reason: 'bad_dates',
  });
  // Matches the timestamp shape but is not a real day; must not be read as
  // 2026-03-02 the way a lenient date parser would.
  add(
    'impossible_calendar_date',
    issue({ valid_until: '2026-02-30T00:00:00Z' }),
    '2026-10-15T00:00:00Z',
    { state: 'INVALID', reason: 'bad_dates' }
  );
  // One second beyond the 10 minute tolerance before issued_at.
  add('clock_rollback', issue(), '2026-10-10T07:49:59Z', {
    state: 'INVALID',
    reason: 'clock_rollback',
  });
  // Clock tolerance (default 10 min, boundary inclusive). Reference is issued_at without a watermark, highestNow with one.
  add('clock_tolerance_inside_no_watermark', issue(), '2026-10-10T07:50:00Z', { state: 'VALID' });
  add('clock_tolerance_outside_no_watermark', issue(), '2026-10-10T07:49:59.999Z', {
    state: 'INVALID',
    reason: 'clock_rollback',
  });
  const watermark: VerifierMemory = { ...EMPTY_MEMORY, maxIssuedAt: BASE.issued_at, highestNow: '2026-10-15T12:00:00.000Z' };
  add('clock_tolerance_inside_watermark', issue(), '2026-10-15T11:50:00Z', { state: 'VALID' }, { memory: watermark });
  add('clock_tolerance_outside_watermark', issue(), '2026-10-15T11:49:59.999Z', {
    state: 'INVALID',
    reason: 'clock_rollback',
  }, { memory: watermark });
  add(
    'future_issued_at',
    issue({
      issued_at: '2026-12-01T00:00:00Z',
      valid_until: '2027-01-01T00:00:00Z',
      grace_until: '2027-01-08T00:00:00Z',
    }),
    '2026-10-15T00:00:00Z',
    { state: 'INVALID', reason: 'clock_rollback' }
  );

  // A trusted set with its own end (optional expires_at; see SPEC section 5): exclusive, checked before any key lookup.
  const issue2 = (payload: Record<string, unknown>, s: Signer) => signPayload(payload, s);
  const endingSet: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [{ key_id: KEY_ID, public_key: publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }], expires_at: '2026-10-20T00:00:00Z' };
  add('keyset_expires_at_last_instant_before', issue(), '2026-10-19T23:59:59.999Z', { state: 'VALID' }, { trusted_keys: endingSet });
  add('expired_keyset_at_expires_at', issue(), '2026-10-20T00:00:00Z', { state: 'INVALID', reason: 'expired_keyset' }, { trusted_keys: endingSet });
  add('expired_keyset_before_unknown_key', issue2({ ...BASE }, { ...signer, keyId: 'other-key' }), '2026-10-20T00:00:00Z', { state: 'INVALID', reason: 'expired_keyset' }, { trusted_keys: endingSet });
  add('bad_format_before_expired_keyset', issue2({ ...BASE, type: 'keyset' }, signer), '2026-10-20T00:00:00Z', { state: 'INVALID', reason: 'bad_format' }, { trusted_keys: endingSet });

  // Key rotation, seen from a licence. The trusted set after a rotation: the old key is retired
  // (it ends just before the new one starts), the new one is open-ended.
  const k2 = testKey(KEY_ID_2, SEED_2);
  const rotated: KeySet = {
    issued_at: '2026-10-10T00:00:00Z',
    keys: [
      { key_id: KEY_ID, public_key: publicKey, active_from: '2026-01-01T00:00:00Z', active_until: '2026-10-09T23:59:59Z' },
      { key_id: KEY_ID_2, public_key: k2.publicKey, active_from: '2026-10-10T00:00:00Z', active_until: null },
    ],
  };
  // The compromised key is not retired but removed: only removal revokes (SPEC 5).
  const afterCompromise: KeySet = { issued_at: '2026-11-01T00:00:00Z', keys: [rotated.keys[1]!] };
  const early = {
    issued_at: '2026-10-05T08:00:00Z',
    valid_until: '2026-11-04T08:00:00Z',
    grace_until: '2026-11-11T08:00:00Z',
  };
  const issueNew = (o: Partial<LicensePayload> = {}) => signPayload({ ...BASE, ...o }, k2.signer);
  add('rotation_old_key_inside_window', issue(early), '2026-10-15T00:00:00Z', { state: 'VALID' }, { trusted_keys: rotated });
  add('rotation_new_key_after_switch', issueNew(), '2026-10-15T00:00:00Z', { state: 'VALID' }, { trusted_keys: rotated });
  add('rotation_retired_key_after_window', issue(), '2026-10-15T00:00:00Z', { state: 'INVALID', reason: 'unknown_key' }, { trusted_keys: rotated });
  add('rotation_new_key_before_active_from', issueNew(early), '2026-10-15T00:00:00Z', { state: 'INVALID', reason: 'unknown_key' }, { trusted_keys: rotated });
  add('rotation_compromised_key_removed', issue(early), '2026-10-15T00:00:00Z', { state: 'INVALID', reason: 'unknown_key' }, { trusted_keys: afterCompromise });
  // Retirement is not revocation: a retired key still signs a licence stamped inside its window, even
  // today, and whoever holds it picks the dates. Only the span limit (grace_until at most 90 days after
  // issued_at) bounds it: this licence is still VALID two months later. Only removing the key stops it.
  const backdated = {
    issued_at: '2026-10-09T23:59:59Z',
    valid_until: '2026-12-31T00:00:00Z',
    grace_until: '2027-01-07T23:59:59Z',
  };
  add('rotation_retired_key_backdated_within_span_is_valid', issue(backdated), '2026-12-20T00:00:00Z', { state: 'VALID' }, { trusted_keys: rotated });
  add('rotation_retired_key_backdated_over_span', issue({ ...backdated, grace_until: '2027-01-08T00:00:00Z' }), '2026-12-20T00:00:00Z', { state: 'INVALID', reason: 'bad_dates' }, { trusted_keys: rotated });
  // The same licence once the key is removed from the set: refused.
  add('rotation_removed_key_backdated_is_refused', issue(backdated), '2026-12-20T00:00:00Z', { state: 'INVALID', reason: 'unknown_key' }, { trusted_keys: afterCompromise });

  // trial is an ordinary status: it follows the dates like active and past_due (SPEC 6, rule 8).
  add('trial_valid', issue({ subscription_status: 'trial' }), '2026-10-15T00:00:00Z', { state: 'VALID' });
  add('trial_grace', issue({ subscription_status: 'trial' }), '2026-11-12T00:00:00Z', { state: 'GRACE' });
  add('trial_expired', issue({ subscription_status: 'trial' }), '2026-11-20T00:00:00Z', { state: 'EXPIRED' });

  // The file is a contract: a case whose recorded expectation disagrees with the
  // reference implementation would publish a lie, so refuse to generate it.
  const trusted: KeySet = {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [
      {
        key_id: KEY_ID,
        public_key: publicKey,
        active_from: '2026-01-01T00:00:00Z',
        active_until: null,
      },
    ],
  };
  for (const c of cases) {
    const r = evaluateLicense({
      envelope: c.envelope,
      installationId: c.input.installation_id,
      keySet: c.trusted_keys ?? trusted,
      memory: c.input.memory,
      now: new Date(c.input.now),
    });
    const reason = r.state === 'INVALID' ? r.reason : undefined;
    if (r.state !== c.expect.state || reason !== c.expect.reason) {
      throw new Error(`vector ${c.name} disagrees with the reference implementation`);
    }
  }

  return {
    format: 1,
    warning: "TEST KEYS ONLY. Never trust key_id 'test-vector-key' or 'test-vector-key-2' in production.",
    trusted_keys: trusted,
    cases,
  };
}

export function buildKeySetVectors(): KeySetVectorFile {
  const k1 = testKey();
  const k2 = testKey(KEY_ID_2, SEED_2);
  const entry = (
    key_id: string,
    public_key: string,
    active_from = '2026-01-01T00:00:00Z',
    active_until: string | null = null
  ): PublicKeyEntry => ({ key_id, public_key, active_from, active_until });
  const k1Open = entry(KEY_ID, k1.publicKey);
  const k2Open = entry(KEY_ID_2, k2.publicKey, '2026-10-10T00:00:00Z');
  const ROOT: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [k1Open] };
  const ISSUED = '2026-10-10T00:00:00Z';
  const rotation = { type: 'keyset' as const, issued_at: ISSUED, keys: [k1Open, k2Open] };
  // signPayload, not signKeySet, for sets the signer would refuse: they still need a
  // valid signature so the verifier's own structural rule is what rejects them.
  const raw = (payload: unknown, signer = k1.signer) => signPayload(payload, signer);

  const cases: KeySetVectorCase[] = [];
  const add = (name: string, signed: unknown, expect: KeySetVectorExpect, trusted = ROOT, now?: string) =>
    cases.push(now === undefined ? { name, trusted, signed, expect } : { name, trusted, signed, now, expect });

  const accepted = signKeySet(rotation, k1.signer);
  add('accept', accepted, { ok: true, key_set: { issued_at: ISSUED, keys: rotation.keys } });
  add('untrusted_signer', signKeySet(rotation, k2.signer), { ok: false, reason: 'unknown_key' });
  // Rule 4: a trusted key with an end date is retiring and may not sign sets, even
  // inside its window, or its holder could backdate one there.
  add(
    'retiring_signer',
    accepted,
    { ok: false, reason: 'unknown_key' },
    { ...ROOT, keys: [entry(KEY_ID, k1.publicKey, '2026-01-01T00:00:00Z', '2026-12-31T00:00:00Z')] }
  );
  add(
    'tampered',
    { ...accepted, payload: { ...accepted.payload, keys: [k1Open, { ...k2Open, key_id: 'evil' }] } },
    { ok: false, reason: 'bad_signature' }
  );
  add('empty_keys', raw({ ...rotation, keys: [] }), { ok: false, reason: 'bad_format' });
  add(
    'duplicate_key_id',
    raw({ ...rotation, keys: [k1Open, { ...k2Open, key_id: KEY_ID }] }),
    { ok: false, reason: 'bad_format' }
  );
  add(
    'reversed_window',
    raw({
      ...rotation,
      keys: [k1Open, { ...k2Open, active_from: '2026-12-01T00:00:00Z', active_until: '2026-11-01T00:00:00Z' }],
    }),
    { ok: false, reason: 'bad_format' }
  );
  // Rule 6: an authentic set that is not strictly newer than the trusted one.
  add('replay_same_issued_at', accepted, { ok: false, reason: 'stale_keyset' }, {
    issued_at: ISSUED,
    keys: [k1Open],
  });
  add('replay_older_issued_at', accepted, { ok: false, reason: 'stale_keyset' }, {
    issued_at: '2026-11-01T00:00:00Z',
    keys: [k1Open],
  });
  // A correctly signed payload claiming to be a licence must never become trust.
  add('wrong_type', raw({ ...rotation, type: 'license' }), { ok: false, reason: 'bad_format' });

  // Optional expires_at of a set (end of its trust, exclusive). Checked only when the caller gives a clock.
  const EXPIRES = '2026-11-10T00:00:00Z';
  const expiring = signKeySet({ ...rotation, expires_at: EXPIRES }, k1.signer);
  add('accept_with_expires_at', expiring, { ok: true, key_set: { issued_at: ISSUED, keys: rotation.keys, expires_at: EXPIRES } });
  add('expires_at_ignored_without_clock', signKeySet({ ...rotation, expires_at: '2026-10-11T00:00:00Z' }, k1.signer), { ok: true, key_set: { issued_at: ISSUED, keys: rotation.keys, expires_at: '2026-10-11T00:00:00Z' } });
  add('accept_one_ms_before_expires_at', expiring, { ok: true, key_set: { issued_at: ISSUED, keys: rotation.keys, expires_at: EXPIRES } }, ROOT, '2026-11-09T23:59:59.999Z');
  add('expired_at_expires_at', expiring, { ok: false, reason: 'expired_keyset' }, ROOT, EXPIRES);
  add('expired_long_after', expiring, { ok: false, reason: 'expired_keyset' }, ROOT, '2027-06-01T00:00:00Z');
  add('expires_at_equals_issued_at', raw({ ...rotation, expires_at: ISSUED }), { ok: false, reason: 'bad_format' });
  add('expires_at_before_issued_at', raw({ ...rotation, expires_at: '2026-10-09T00:00:00Z' }), { ok: false, reason: 'bad_format' });
  add('expires_at_not_a_timestamp', raw({ ...rotation, expires_at: 'next week' }), { ok: false, reason: 'bad_format' });
  add('expires_at_null', raw({ ...rotation, expires_at: null }), { ok: false, reason: 'bad_format' });
  // An expired TRUSTED set still accepts its successor: otherwise an expired set could never be replaced.
  add('expired_trusted_set_accepts_successor', accepted, { ok: true, key_set: { issued_at: ISSUED, keys: rotation.keys } }, { ...ROOT, expires_at: '2026-02-01T00:00:00Z' }, '2026-10-10T00:00:00Z');

  // Rotation chain. A graceful rotation retires the old key and opens the new one in one set.
  const retired = entry(KEY_ID, k1.publicKey, '2026-01-01T00:00:00Z', '2026-10-09T23:59:59Z');
  const graceful = signKeySet({ type: 'keyset', issued_at: ISSUED, keys: [retired, k2Open] }, k1.signer);
  add('accept_retiring_old_key', graceful, { ok: true, key_set: { issued_at: ISSUED, keys: [retired, k2Open] } });
  // Second hop: the new key drops the old one. Trusted is the set after the first hop.
  const hop1: KeySet = { issued_at: ISSUED, keys: [k1Open, k2Open] };
  const HOP2 = '2026-11-01T00:00:00Z';
  add(
    'second_hop_removes_old_key',
    signKeySet({ type: 'keyset', issued_at: HOP2, keys: [k2Open] }, k2.signer),
    { ok: true, key_set: { issued_at: HOP2, keys: [k2Open] } },
    hop1
  );
  // A removed key cannot sign its own way back in.
  const hop2: KeySet = { issued_at: HOP2, keys: [k2Open] };
  add(
    'removed_key_cannot_sign_next',
    signKeySet({ type: 'keyset', issued_at: '2026-12-01T00:00:00Z', keys: [k1Open, k2Open] }, k1.signer),
    { ok: false, reason: 'unknown_key' },
    hop2
  );
  // An older set that restores the removed key is stale (and signed by a removed key besides).
  add('old_set_cannot_restore_removed_key', accepted, { ok: false, reason: 'unknown_key' }, hop2);

  // Same rule as the licence vectors: refuse to publish an expectation the
  // reference implementation disagrees with.
  for (const c of cases) {
    const r = acceptKeySet(c.signed, c.trusted, c.now === undefined ? undefined : new Date(c.now));
    const expected = c.expect.ok
      ? { ok: true, keySet: c.expect.key_set }
      : { ok: false, reason: c.expect.reason };
    if (JSON.stringify(r) !== JSON.stringify(expected)) {
      throw new Error(`key-set vector ${c.name} disagrees with the reference implementation`);
    }
  }

  return {
    format: 1,
    warning:
      "TEST KEYS ONLY. Never trust key_id 'test-vector-key' or 'test-vector-key-2' in production.",
    cases,
  };
}

export type LicenseCheckVectorExpect = { ok: true } | { ok: false; reason: LicenseCheckRejection };

export interface LicenseCheckVectorCase {
  name: string;
  signed: unknown;
  input: {
    expected: { product: string; clientId: string; installationId: string | null; nonce: string };
    now: string;
    skewMs?: number;
  };
  expect: LicenseCheckVectorExpect;
  /** When present, the trusted set for this case instead of the file's `trusted_keys`. */
  trusted_keys?: KeySet;
}

export interface LicenseCheckVectorFile {
  format: 1;
  warning: string;
  trusted_keys: KeySet;
  cases: LicenseCheckVectorCase[];
}

const CHECK_NONCE = 'AbCdEfGhIjKlMnOp0123';
const CHECK_BASE: LicenseCheckPayload = {
  type: 'license_check',
  product: 'hotel',
  client_id: 'c-1',
  installation_id: null,
  nonce: CHECK_NONCE,
  result: 'active',
  subscription_status: 'active',
  modules: ['hotel.core', 'pos'],
  limits: { rooms: 40, users: null },
  current_period_end: '2026-12-31T00:00:00.000Z',
  grace_until: '2027-01-07T00:00:00.000Z',
  error_code: null,
  issued_at: '2026-12-21T10:00:00.000Z',
  expires_at: '2026-12-21T10:10:00.000Z',
};

export function buildLicenseCheckVectors(): LicenseCheckVectorFile {
  const { signer, publicKey } = testKey();
  const retired = testKey(KEY_ID_2, SEED_2);
  const trusted: KeySet = {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [
      { key_id: KEY_ID, public_key: publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null },
      // Retired at 09:00 on the day of the vectors: it may vouch only for answers stamped up to then.
      { key_id: KEY_ID_2, public_key: retired.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: '2026-12-21T09:00:00Z' },
    ],
  };
  const issue = (o: Record<string, unknown> = {}, s: Signer = signer) =>
    signPayload({ ...CHECK_BASE, ...o }, s);
  const cases: LicenseCheckVectorCase[] = [];
  const add = (
    name: string,
    signed: unknown,
    now: string,
    expect: LicenseCheckVectorExpect,
    expected: Partial<LicenseCheckVectorCase['input']['expected']> = {},
    skewMs?: number,
    trustedKeys?: KeySet
  ): void => {
    cases.push({
      name,
      signed,
      input: {
        expected: { product: 'hotel', clientId: 'c-1', installationId: null, nonce: CHECK_NONCE, ...expected },
        now,
        ...(skewMs === undefined ? {} : { skewMs }),
      },
      expect,
      ...(trustedKeys === undefined ? {} : { trusted_keys: trustedKeys }),
    });
  };
  const ok = { ok: true } as const;
  const no = (reason: LicenseCheckRejection) => ({ ok: false, reason }) as const;
  const fresh = '2026-12-21T10:01:00.000Z';

  add('valid', issue(), fresh, ok);
  add('valid_with_installation', issue({ installation_id: 'inst-1' }), fresh, ok, { installationId: 'inst-1' });
  add('valid_result_none', issue({ result: 'none', subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null }), fresh, ok);
  add('boundary_last_instant_before_expiry_plus_skew', issue(), '2026-12-21T10:14:59.999Z', ok);
  add('boundary_expired_at_expiry_plus_skew', issue(), '2026-12-21T10:15:00.000Z', no('expired'));
  add('boundary_issued_at_plus_skew_ahead', issue(), '2026-12-21T09:55:00.000Z', ok);
  add('not_yet_valid', issue(), '2026-12-21T09:54:59.999Z', no('not_yet_valid'));
  add('missing_signed', null, fresh, no('missing_signed'));
  add('bad_format_not_an_object', 'signed', fresh, no('bad_format'));
  add('bad_format_envelope_version', { ...issue(), format: 2 }, fresh, no('bad_format'));
  add('bad_format_payload_is_a_licence_type', issue({ type: 'license' }), fresh, no('bad_format'));
  add('bad_format_lifetime_over_10_minutes', issue({ expires_at: '2026-12-21T10:10:00.001Z' }), fresh, no('bad_format'));
  add('bad_format_expires_before_issued', issue({ expires_at: '2026-12-21T09:59:59.000Z' }), fresh, no('bad_format'));
  add('bad_format_unknown_subscription_status', issue({ subscription_status: 'cancelled' }), fresh, no('bad_format'));
  // Everything else is valid for a non-active answer, so only the result itself can reject it.
  add('bad_format_unknown_result', issue({ result: 'maybe', subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null, error_code: null }), fresh, no('bad_format'));
  add('unknown_key', issue({}, { ...signer, keyId: 'other-key' }), fresh, no('unknown_key'));
  // now is already inside the key's window; only issued_at is before it.
  add('key_not_yet_active_at_issued_at', issue({ issued_at: '2025-12-31T23:59:59.000Z', expires_at: '2025-12-31T23:59:59.500Z' }), '2026-01-01T00:00:01.000Z', no('unknown_key'));
  add('retired_key_vouches_for_answer_stamped_inside_its_window', issue({ issued_at: '2026-12-21T08:50:00.000Z', expires_at: '2026-12-21T09:00:00.000Z' }, { ...retired.signer }), '2026-12-21T09:01:00.000Z', ok);
  add('retired_key_cannot_vouch_for_answer_stamped_after_retirement', issue({ issued_at: '2026-12-21T09:00:01.000Z', expires_at: '2026-12-21T09:10:00.000Z' }, { ...retired.signer }), '2026-12-21T09:01:00.000Z', no('unknown_key'));
  const good = issue();
  add('bad_signature_tampered_modules', { ...good, payload: { ...good.payload, modules: ['hotel.core', 'pos', 'extra'] } }, fresh, no('bad_signature'));
  add('bad_signature_tampered_period_end', { ...good, payload: { ...good.payload, current_period_end: '2030-12-31T00:00:00.000Z' } }, fresh, no('bad_signature'));
  add('wrong_product', issue({ product: 'pos' }), fresh, no('wrong_product'));
  add('wrong_client', issue({ client_id: 'c-2' }), fresh, no('wrong_client'));
  add('wrong_installation_payload_has_none', issue(), fresh, no('wrong_installation'), { installationId: 'inst-1' });
  add('wrong_installation_payload_has_one', issue({ installation_id: 'inst-2' }), fresh, no('wrong_installation'), { installationId: 'inst-1' });
  add('wrong_installation_unasked', issue({ installation_id: 'inst-1' }), fresh, no('wrong_installation'));
  add('wrong_nonce', issue({ nonce: 'ZyXwVuTsRqPoNmLk9876' }), fresh, no('wrong_nonce'));
  add('wrong_nonce_payload_has_none', issue({ nonce: null }), fresh, no('wrong_nonce'));


  // Field types
  add('bad_format_modules_not_strings', issue({ modules: [1] }), fresh, no('bad_format'));
  add('bad_format_limit_negative', issue({ limits: { rooms: -1 } }), fresh, no('bad_format'));
  add('bad_format_current_period_end_malformed', issue({ current_period_end: 'tomorrow' }), fresh, no('bad_format'));
  add('bad_format_grace_until_malformed', issue({ grace_until: '2027-01-07' }), fresh, no('bad_format'));
  add('bad_format_error_code_not_a_string', issue({ result: 'error', subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null, error_code: 5 }), fresh, no('bad_format'));
  add('bad_format_installation_id_not_a_string', issue({ installation_id: 7 }), fresh, no('bad_format'));
  add('bad_format_expires_equals_issued', issue({ expires_at: '2026-12-21T10:00:00.000Z' }), fresh, no('bad_format'));

  // Rules between fields: a signed answer cannot contradict itself
  const empty = { subscription_status: null, modules: [], limits: {} };
  add('valid_suspended', issue({ result: 'suspended', ...empty, current_period_end: null, grace_until: null }), fresh, ok);
  add('valid_expired_keeps_its_dates', issue({ result: 'expired', ...empty }), fresh, ok);
  add('valid_error_with_code', issue({ result: 'error', ...empty, current_period_end: null, grace_until: null, error_code: 'catalogue_drift' }), fresh, ok);
  add('bad_format_suspended_with_modules', issue({ result: 'suspended', ...empty, modules: ['pos'], current_period_end: null, grace_until: null }), fresh, no('bad_format'));
  add('bad_format_none_with_limits', issue({ result: 'none', ...empty, limits: { rooms: 1 }, current_period_end: null, grace_until: null }), fresh, no('bad_format'));
  add('bad_format_expired_with_subscription_status', issue({ result: 'expired', ...empty, subscription_status: 'active' }), fresh, no('bad_format'));
  add('bad_format_active_without_subscription_status', issue({ subscription_status: null }), fresh, no('bad_format'));
  add('bad_format_active_without_dates', issue({ current_period_end: null, grace_until: null }), fresh, no('bad_format'));
  add('bad_format_none_with_dates', issue({ result: 'none', ...empty }), fresh, no('bad_format'));
  add('bad_format_error_without_code', issue({ result: 'error', ...empty, current_period_end: null, grace_until: null }), fresh, no('bad_format'));
  add('bad_format_active_with_error_code', issue({ error_code: 'x' }), fresh, no('bad_format'));

  // The caller's skew setting
  add('skew_zero_expires_at_expires_at', issue(), '2026-12-21T10:10:00.000Z', no('expired'), {}, 0);
  add('skew_zero_last_instant_before_expiry', issue(), '2026-12-21T10:09:59.999Z', ok, {}, 0);
  add('skew_zero_issued_in_the_future', issue(), '2026-12-21T09:59:59.999Z', no('not_yet_valid'), {}, 0);
  add('skew_zero_issued_exactly_now', issue(), '2026-12-21T10:00:00.000Z', ok, {}, 0);
  add('skew_one_minute_expired_after_a_minute', issue(), '2026-12-21T10:11:00.000Z', no('expired'), {}, 60_000);

  // Order of the checks (the contract's step order): the first failing step names the reason
  add('order_unknown_key_before_product', issue({ product: 'pos' }, { ...signer, keyId: 'other-key' }), fresh, no('unknown_key'));
  add('order_bad_signature_before_product', { ...good, payload: { ...good.payload, product: 'pos' } }, fresh, no('bad_signature'));
  add('order_product_before_client', issue({ product: 'pos', client_id: 'c-2' }), fresh, no('wrong_product'));
  add('order_client_before_installation', issue({ client_id: 'c-2' }), fresh, no('wrong_client'), { installationId: 'inst-1' });
  add('order_installation_before_nonce', issue({ nonce: 'ZyXwVuTsRqPoNmLk9876' }), fresh, no('wrong_installation'), { installationId: 'inst-1' });
  add('order_nonce_before_expiry', issue({ nonce: 'ZyXwVuTsRqPoNmLk9876' }), '2026-12-21T10:15:00.000Z', no('wrong_nonce'));
  add('order_bad_format_before_key', issue({ type: 'license' }, { ...signer, keyId: 'other-key' }), fresh, no('bad_format'));

  // A trusted set with its own end (optional expires_at): exclusive, checked after bad_format and before any key lookup.
  const ending: KeySet = { ...trusted, expires_at: '2026-12-21T10:02:00.000Z' };
  add('keyset_expires_at_last_instant_before', issue(), '2026-12-21T10:01:59.999Z', ok, {}, undefined, ending);
  add('expired_keyset_at_expires_at', issue(), '2026-12-21T10:02:00.000Z', no('expired_keyset'), {}, undefined, ending);
  add('order_expired_keyset_before_unknown_key', issue({}, { ...signer, keyId: 'other-key' }), '2026-12-21T10:02:00.000Z', no('expired_keyset'), {}, undefined, ending);
  add('order_expired_keyset_before_product', issue({ product: 'pos' }), '2026-12-21T10:02:00.000Z', no('expired_keyset'), {}, undefined, ending);
  add('order_bad_format_before_expired_keyset', issue({ type: 'license' }), '2026-12-21T10:02:00.000Z', no('bad_format'), {}, undefined, ending);

  // Self-check against the reference implementation, as the other vector builders do.
  for (const c of cases) {
    const r = verifySignedLicenseCheck({
      signed: c.signed,
      keySet: c.trusted_keys ?? trusted,
      expected: c.input.expected,
      now: new Date(c.input.now),
      ...(c.input.skewMs === undefined ? {} : { skewMs: c.input.skewMs }),
    });
    if (r.ok !== c.expect.ok || (!r.ok && !c.expect.ok && r.reason !== c.expect.reason)) {
      throw new Error(`licence-check vector ${c.name} disagrees with the reference implementation`);
    }
  }

  return {
    format: 1,
    warning: "TEST KEYS ONLY. Never trust key_id 'test-vector-key' in production.",
    trusted_keys: trusted,
    cases,
  };
}

function write(relative: string, data: unknown): void {
  const out = fileURLToPath(new URL(relative, import.meta.url));
  mkdirSync(dirname(out), { recursive: true });
  // U+FFFF is a noncharacter that editors and terminals render as nothing or
  // replace; escaping it keeps the sort-order vector visible and intact. The escape
  // is plain JSON, so parsers read back the same string.
  const text = JSON.stringify(data, null, 2).replace(/\uFFFF/g, '\\uffff');
  writeFileSync(out, `${text}\n`, 'utf8');
}

function main(): void {
  write('../vectors/license-v1.json', buildVectors());
  write('../vectors/keyset-v1.json', buildKeySetVectors());
  write('../vectors/license-check-v1.json', buildLicenseCheckVectors());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
