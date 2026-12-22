import { findKey, keySetExpired } from './keyset.js';
import type { KeySet } from './keyset.js';
import { MAX_CLOCK_SKEW_MS, NONCE_PATTERN } from './request-signature.js';
import { signPayload, verifyPayloadSignature } from './signing.js';
import { parseUtc } from './timestamp.js';
import type { Signer } from './types.js';
import { isNonNegativeSafeInteger, isRecord } from './validate.js';

// The signed answer of POST /v1/licenses/check (Admin Panel docs/contracts/signed-license-check.md).
// It shares the licence envelope and signing keys, so `type` keeps its signature from being
// reused as a licence or a key set.

/** Longest lifetime a signed check may claim: issued_at + 10 minutes. */
export const CHECK_MAX_AGE_MS = 600_000;

export type CheckResult = 'active' | 'expired' | 'suspended' | 'none' | 'error';
const RESULTS = ['active', 'expired', 'suspended', 'none', 'error'] as const satisfies readonly CheckResult[];
const CHECK_STATUSES = ['trial', 'active', 'past_due'] as const;

export interface LicenseCheckPayload {
  type: 'license_check';
  product: string;
  client_id: string;
  installation_id: string | null;
  nonce: string | null;
  result: CheckResult;
  /** trial, active or past_due when result is active, else null. */
  subscription_status: (typeof CHECK_STATUSES)[number] | null;
  modules: string[];
  /** A limit the plan does not carry is absent; null means unlimited. */
  limits: Record<string, number | null>;
  current_period_end: string | null;
  grace_until: string | null;
  error_code: string | null;
  issued_at: string;
  expires_at: string;
}

export interface LicenseCheckEnvelope {
  format: 1;
  key_id: string;
  payload: LicenseCheckPayload;
  signature: string;
}

const nullableString = (v: unknown): boolean => v === null || typeof v === 'string';
const nullableUtc = (v: unknown): boolean => v === null || (typeof v === 'string' && !Number.isNaN(parseUtc(v)));

/** Structural rules shared by the signer (throws) and the verifier (returns a reason). */
export function licenseCheckPayloadProblem(v: unknown): string | null {
  if (!isRecord(v)) return 'payload is not an object';
  if (v.type !== 'license_check') return 'payload.type is not "license_check"';
  for (const k of ['product', 'client_id']) {
    if (typeof v[k] !== 'string') return `payload.${k} is not a string`;
  }
  for (const k of ['installation_id', 'nonce', 'error_code']) {
    if (!nullableString(v[k])) return `payload.${k} is neither null nor a string`;
  }
  if (typeof v.result !== 'string' || !(RESULTS as readonly string[]).includes(v.result)) {
    return 'payload.result is not a known result';
  }
  if (
    v.subscription_status !== null &&
    (typeof v.subscription_status !== 'string' ||
      !(CHECK_STATUSES as readonly string[]).includes(v.subscription_status))
  ) {
    return 'payload.subscription_status is not null, trial, active or past_due';
  }
  if (!Array.isArray(v.modules) || !v.modules.every((m) => typeof m === 'string')) {
    return 'payload.modules is not an array of strings';
  }
  if (!isRecord(v.limits)) return 'payload.limits is not an object';
  if (!Object.values(v.limits).every((n) => n === null || isNonNegativeSafeInteger(n))) {
    return 'payload.limits has a value that is neither null nor a non-negative safe integer';
  }
  for (const k of ['current_period_end', 'grace_until']) {
    if (!nullableUtc(v[k])) return `payload.${k} is neither null nor a UTC timestamp`;
  }
  for (const k of ['issued_at', 'expires_at']) {
    if (typeof v[k] !== 'string' || Number.isNaN(parseUtc(v[k] as string))) {
      return `payload.${k} is not a UTC timestamp`;
    }
  }
  // Rules between fields (contract table): everything but the result and the lifetime is
  // "empty / null" unless the result says otherwise, so a signed answer cannot say
  // "suspended" and still carry modules.
  if (v.result === 'active') {
    if (v.subscription_status === null) return 'payload.subscription_status is null although result is active';
  } else {
    if (v.subscription_status !== null) return 'payload.subscription_status is set although result is not active';
    if (v.modules.length > 0) return 'payload.modules is not empty although result is not active';
    if (Object.keys(v.limits).length > 0) return 'payload.limits is not empty although result is not active';
  }
  const hasDates = v.result === 'active' || v.result === 'expired';
  for (const k of ['current_period_end', 'grace_until']) {
    if (hasDates !== (v[k] !== null)) {
      return `payload.${k} must be ${hasDates ? 'set' : 'null'} when result is ${String(v.result)}`;
    }
  }
  if ((v.result === 'error') !== (v.error_code !== null)) {
    return 'payload.error_code must be set when result is error, and null otherwise';
  }
  const issued = parseUtc(v.issued_at as string);
  const expires = parseUtc(v.expires_at as string);
  if (expires <= issued) return 'payload.expires_at is not after issued_at';
  if (expires - issued > CHECK_MAX_AGE_MS) return 'payload.expires_at is more than 10 minutes after issued_at';
  return null;
}

const MAX_COPY_DEPTH = 16;
const MAX_COPY_NODES = 10000;

/**
 * Private copy built from this module's own realm. structuredClone returns objects of the host
 * realm, which canonicalize rejects as non-plain under Jest's node environment. Reads every
 * property once (so getters cannot change their answer), accepts JSON values only, and throws
 * TypeError for anything else, for cycles and for excess depth.
 */
function copyJson(value: unknown, depth = 0, budget = { left: MAX_COPY_NODES }): unknown {
  // A shared object (DAG) is copied once per reference: cap the total, not only the depth.
  if (--budget.left < 0) throw new TypeError('too many nodes');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number');
    return value;
  }
  if (typeof value !== 'object' || depth > MAX_COPY_DEPTH) throw new TypeError('not a JSON value');
  if (Array.isArray(value)) return Array.from({ length: value.length }, (_, i) => copyJson(value[i], depth + 1, budget));
  // Plain in any realm: null prototype, or a prototype that itself has none (Object.prototype).
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) throw new TypeError('not a plain object');
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    // defineProperty, not assignment: a "__proto__" key must stay an own key, as in JSON.parse and
    // structuredClone, not call the prototype setter and vanish from what is signed.
    Object.defineProperty(out, key, {
      value: copyJson((value as Record<string, unknown>)[key], depth + 1, budget),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/**
 * Signs a licence-check answer after the structural rules every hub applies, throwing TypeError
 * otherwise, so the Admin Panel cannot sign an answer the hubs would reject.
 */
export function signLicenseCheck(payload: LicenseCheckPayload, signer: Signer): LicenseCheckEnvelope {
  // One copy, taken first: what is validated is exactly what is signed and returned, even if the
  // caller's object has getters or changes meanwhile.
  const copy = copyJson(payload) as LicenseCheckPayload;
  const problem = licenseCheckPayloadProblem(copy);
  if (problem) throw new TypeError(`signLicenseCheck: ${problem}`);
  return signPayload(copy, signer);
}

export type LicenseCheckRejection =
  | 'missing_signed'
  | 'bad_format'
  | 'unknown_key'
  | 'expired_keyset'
  | 'bad_signature'
  | 'wrong_product'
  | 'wrong_client'
  | 'wrong_installation'
  | 'wrong_nonce'
  | 'not_yet_valid'
  | 'expired';

export type LicenseCheckVerdict =
  | { ok: true; payload: LicenseCheckPayload }
  | { ok: false; reason: LicenseCheckRejection };

export interface VerifyLicenseCheckInput {
  /** The response's `signed` field, as received. Undefined when the response had none. */
  signed: unknown;
  /** The key set the hub trusts (pinned root, later sets via acceptKeySet). */
  keySet: KeySet;
  /** What the hub asked. `nonce` is the fresh random value sent with this request. */
  expected: { product: string; clientId: string; installationId?: string | null; nonce: string };
  now: Date;
  /** Defaults to MAX_CLOCK_SKEW_MS (5 minutes), which is also the largest value accepted. */
  skewMs?: number;
}

/**
 * Verifies the `signed` field of a licence check. `ok: true` means the answer is genuine, fresh and
 * about this request. It does NOT mean licensed: the caller must still require
 * `payload.result === 'active'` before it grants any module. Fail closed: the caller must grant nothing on
 * `ok: false` and must take result, modules, limits and dates from `payload`, never from the
 * unsigned top-level fields. `unknown_key` after a rotation means: refetch the key set, accept it
 * with acceptKeySet and call again once. Never throws on hostile `signed`; throws TypeError for a
 * programming error: an invalid `now`, a `skewMs` that is not a non-negative safe integer, or an
 * `expected.nonce` that is not a valid nonce (a hub that sends none accepts replays).
 */
export function verifySignedLicenseCheck(input: VerifyLicenseCheckInput): LicenseCheckVerdict {
  const { signed, keySet, expected, now } = input;
  // Programming errors throw, as in evaluateLicense: an invalid clock or skew must not turn into
  // "no time check" (NaN makes every comparison false).
  // One read through the intrinsic: it throws TypeError for anything that is not a Date, works for a
  // Date from another realm (vm, jsdom) and ignores a subclass's overridden getTime.
  const t = Date.prototype.getTime.call(now);
  if (Number.isNaN(t)) throw new TypeError('now is an invalid Date');
  const skew = input.skewMs ?? MAX_CLOCK_SKEW_MS;
  // Capped at the contract's 5 minutes: a larger value (or a typo) would accept year-old answers.
  if (!isNonNegativeSafeInteger(skew) || skew > MAX_CLOCK_SKEW_MS) {
    throw new TypeError('skewMs is not an integer from 0 to MAX_CLOCK_SKEW_MS');
  }
  if (typeof expected.nonce !== 'string' || !NONCE_PATTERN.test(expected.nonce)) {
    throw new TypeError('verifySignedLicenseCheck: expected.nonce must match NONCE_PATTERN');
  }
  if (signed === undefined || signed === null) return { ok: false, reason: 'missing_signed' };
  if (!isRecord(signed) || signed.format !== 1) return { ok: false, reason: 'bad_format' };
  // Each field is read once, so a getter cannot show one value to the check and another to the use.
  const keyId = signed.key_id;
  const signature = signed.signature;
  if (typeof keyId !== 'string' || typeof signature !== 'string') return { ok: false, reason: 'bad_format' };
  // Work on one private copy, so what is verified is exactly what is returned and a getter or a
  // later mutation by the caller cannot change it in between.
  let payload: LicenseCheckPayload;
  try {
    payload = copyJson(signed.payload) as LicenseCheckPayload;
  } catch {
    return { ok: false, reason: 'bad_format' };
  }
  if (licenseCheckPayloadProblem(payload) !== null) return { ok: false, reason: 'bad_format' };
  // The key is looked up at the signing time the payload claims, as for licences: a key is
  // trusted only inside its window, and verification below proves issued_at was not altered.
  // A key set past its own end is refused before any key is looked up; the caller refetches a newer set.
  if (keySetExpired(keySet, t)) return { ok: false, reason: 'expired_keyset' };
  const entry = findKey(keySet, keyId, new Date(parseUtc(payload.issued_at)));
  if (!entry) return { ok: false, reason: 'unknown_key' };
  if (!verifyPayloadSignature(payload, signature, entry.public_key)) {
    return { ok: false, reason: 'bad_signature' };
  }
  if (payload.product !== expected.product) return { ok: false, reason: 'wrong_product' };
  if (payload.client_id !== expected.clientId) return { ok: false, reason: 'wrong_client' };
  if (payload.installation_id !== (expected.installationId ?? null)) {
    return { ok: false, reason: 'wrong_installation' };
  }
  if (payload.nonce !== expected.nonce) return { ok: false, reason: 'wrong_nonce' };
  // Written as positives so that anything odd falls into the rejection, never past it.
  if (!(t >= parseUtc(payload.issued_at) - skew)) return { ok: false, reason: 'not_yet_valid' };
  if (!(t < parseUtc(payload.expires_at) + skew)) return { ok: false, reason: 'expired' };
  return { ok: true, payload };
}
