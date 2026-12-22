import { parseUtc } from './timestamp.js';
import type { ExpiryMode, SubscriptionStatus } from './types.js';

// The structural rules live here once so the signer (which throws) and the verifiers
// (which return a reason) cannot drift apart: a licence the Admin Panel can issue is
// exactly a licence every installation will parse. Each function returns a
// human-readable problem, or null when the value is well formed.

// Strict on purpose: an unknown subscription_status or expiry_mode value fails
// closed as bad_format. Spec 2's "ignore unknown fields" covers unknown fields
// and module keys, not unknown values of a known field: a verifier cannot know
// whether a new status means "locked" or "open", so a new value needs a format bump.
// "satisfies" proves every listed value is a valid member of the exported type; the
// two assertions below prove the converse (no member is missing), so adding a value
// to the type without updating the list is a compile error here.
const STATUSES = [
  'trial',
  'active',
  'past_due',
  'suspended',
  'cancelled',
] as const satisfies readonly SubscriptionStatus[];
const EXPIRY_MODES = ['hard_lock', 'safe_mode'] as const satisfies readonly ExpiryMode[];

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _statusesComplete: Equal<(typeof STATUSES)[number], SubscriptionStatus> = true;
const _modesComplete: Equal<(typeof EXPIRY_MODES)[number], ExpiryMode> = true;
void _statusesComplete;
void _modesComplete;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Safe, not just integral: above 2^53 two different integers can share one double,
// so a revision or limit there means different things to different languages.
export function isNonNegativeSafeInteger(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

/** SPEC 6 rule 1, payload part. */
export function licensePayloadProblem(v: unknown): string | null {
  if (!isRecord(v)) return 'payload is not an object';
  if (v.type !== 'license') return 'payload.type is not "license"';
  for (const k of [
    'license_id',
    'client_id',
    'product',
    'installation_id',
    'issued_at',
    'valid_until',
    'grace_until',
  ]) {
    if (typeof v[k] !== 'string') return `payload.${k} is not a string`;
  }
  // Stored in memory.highestRevision, which must satisfy the same rule; accepting
  // 1.5 here would lock the installation out.
  if (!isNonNegativeSafeInteger(v.revision)) {
    return 'payload.revision is not a non-negative safe integer';
  }
  if (
    typeof v.subscription_status !== 'string' ||
    !(STATUSES as readonly string[]).includes(v.subscription_status)
  ) {
    return 'payload.subscription_status is not a known status';
  }
  if (
    typeof v.expiry_mode !== 'string' ||
    !(EXPIRY_MODES as readonly string[]).includes(v.expiry_mode)
  ) {
    return 'payload.expiry_mode is not a known mode';
  }
  if (!Array.isArray(v.modules) || !v.modules.every((m) => typeof m === 'string')) {
    return 'payload.modules is not an array of strings';
  }
  if (!isRecord(v.limits)) return 'payload.limits is not an object';
  if (!Object.values(v.limits).every((n) => n === null || isNonNegativeSafeInteger(n))) {
    return 'payload.limits has a value that is neither null nor a non-negative safe integer';
  }
  if (!isRecord(v.claims)) return 'payload.claims is not an object';
  return null;
}

// Dates inside entries are checked too: a malformed active_from/active_until would be
// stored as trusted and then silently make findKey match nothing (or everything).
function keyEntryProblem(v: unknown, i: number): string | null {
  if (!isRecord(v)) return `keys[${i}] is not an object`;
  if (typeof v.key_id !== 'string') return `keys[${i}].key_id is not a string`;
  if (typeof v.public_key !== 'string') return `keys[${i}].public_key is not a string`;
  if (typeof v.active_from !== 'string' || Number.isNaN(parseUtc(v.active_from))) {
    return `keys[${i}].active_from is not a UTC timestamp`;
  }
  if (v.active_until === null) return null;
  if (typeof v.active_until !== 'string' || Number.isNaN(parseUtc(v.active_until))) {
    return `keys[${i}].active_until is neither null nor a UTC timestamp`;
  }
  return null;
}

/** SPEC 5.1 rules 1 (payload part) to 3. */
export function keySetPayloadProblem(v: unknown): string | null {
  if (!isRecord(v)) return 'payload is not an object';
  if (v.type !== 'keyset') return 'payload.type is not "keyset"';
  if (typeof v.issued_at !== 'string' || Number.isNaN(parseUtc(v.issued_at))) {
    return 'payload.issued_at is not a UTC timestamp';
  }
  if (v.expires_at !== undefined) {
    // Written as a positive: a non-string or unparsable value (NaN) fails the comparison.
    if (!(typeof v.expires_at === 'string' && parseUtc(v.expires_at) > parseUtc(v.issued_at))) {
      return 'payload.expires_at is not a UTC timestamp after issued_at';
    }
  }
  if (!Array.isArray(v.keys)) return 'payload.keys is not an array';
  for (let i = 0; i < v.keys.length; i++) {
    const problem = keyEntryProblem(v.keys[i], i);
    if (problem) return problem;
  }
  // An empty set would revoke every key and leave the installation unable to ever
  // accept another set; a reversed window can never match; a duplicate key_id makes
  // findKey's answer depend on entry order. All three are publisher mistakes that
  // must not be installed as trust.
  if (v.keys.length === 0) return 'payload.keys is empty';
  const seen = new Set<string>();
  for (const entry of v.keys as { key_id: string; active_from: string; active_until: string | null }[]) {
    if (seen.has(entry.key_id)) return `payload.keys has a duplicate key_id "${entry.key_id}"`;
    seen.add(entry.key_id);
    if (entry.active_until !== null && parseUtc(entry.active_from) > parseUtc(entry.active_until)) {
      return `key "${entry.key_id}" has active_from after active_until`;
    }
  }
  return null;
}
