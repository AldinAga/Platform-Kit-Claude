import { findKey, keySetExpired } from './keyset.js';
import { verifyPayloadSignature } from './signing.js';
import { parseUtc } from './timestamp.js';
import type { KeySet, LicensePayload } from './types.js';
import { isNonNegativeSafeInteger, isRecord, licensePayloadProblem } from './validate.js';

export type LicenseState = 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID';
export type InvalidReason =
  | 'bad_format'
  | 'unknown_key'
  | 'expired_keyset'
  | 'bad_signature'
  | 'wrong_installation'
  | 'stale_revision'
  | 'bad_dates'
  | 'clock_rollback';

export interface VerifierMemory {
  highestRevision: number;
  maxIssuedAt: string | null;
  lastServerTime: string | null;
  /**
   * Highest local clock reading seen by a successful evaluation, capped at that licence's grace_until.
   * Optional: memory saved by an older version has none. Without it, setting the clock back after expiry
   * (offline, no server time) would revive the licence.
   */
  highestNow?: string | null;
}

// Frozen because it is shared: a caller that mutated it in place would change the
// starting memory of every later evaluation in the process.
export const EMPTY_MEMORY: Readonly<VerifierMemory> = Object.freeze({
  highestRevision: 0,
  maxIssuedAt: null,
  lastServerTime: null,
});

export interface EvaluateInput {
  envelope: unknown;
  installationId: string;
  keySet: KeySet;
  memory: VerifierMemory;
  now: Date;
  clockToleranceMs?: number;
  /**
   * Longest allowed grace_until - issued_at, in ms (default 90 days). Retiring a key
   * does not revoke it, so this is what bounds a licence backdated with a retired or
   * leaked key. A product whose lease is longer must pass a larger value.
   */
  maxLicenseSpanMs?: number;
}

export type LicenseEvaluation =
  | { state: 'INVALID'; reason: InvalidReason }
  | { state: 'VALID' | 'GRACE' | 'EXPIRED'; payload: LicensePayload; memory: VerifierMemory };

const DEFAULT_CLOCK_TOLERANCE_MS = 600_000;
// 90 days: covers the platform's 30-day term plus 7-day grace (spec 6.3) with room
// for per-product leases.
const DEFAULT_MAX_LICENSE_SPAN_MS = 7_776_000_000;

function checkMemoryTimestamp(name: string, value: string | null): number {
  if (value === null) return -Infinity;
  const t = parseUtc(value);
  // Memory is written only by this SDK, so a bad value is a bug in the caller's
  // storage, not a bad licence; failing loudly beats silently dropping the guard.
  if (Number.isNaN(t)) throw new TypeError(`memory.${name} is not a UTC ISO 8601 timestamp`);
  return t;
}

export function evaluateLicense(input: EvaluateInput): LicenseEvaluation {
  const { envelope, installationId, keySet, memory, now } = input;
  const tolerance = input.clockToleranceMs ?? DEFAULT_CLOCK_TOLERANCE_MS;
  const maxSpan = input.maxLicenseSpanMs ?? DEFAULT_MAX_LICENSE_SPAN_MS;
  // NaN would make the span check reject everything and a negative value nothing
  // sensible; a caller bug, not a licence state.
  if (!isNonNegativeSafeInteger(maxSpan)) {
    throw new TypeError('maxLicenseSpanMs is not a non-negative safe integer');
  }
  const nowMs = now.getTime();
  if (Number.isNaN(nowMs)) throw new TypeError('now is an invalid Date');
  // NaN or a negative would make `revision < highestRevision` false for every
  // licence and silently disable the rollback guard; same reasoning as the
  // timestamps below: bad memory is the caller's bug, so fail loudly.
  if (!isNonNegativeSafeInteger(memory.highestRevision)) {
    throw new TypeError('memory.highestRevision is not a non-negative safe integer');
  }
  const memoryIssuedMs = checkMemoryTimestamp('maxIssuedAt', memory.maxIssuedAt);
  const memoryServerMs = checkMemoryTimestamp('lastServerTime', memory.lastServerTime);
  const memoryNowMs = checkMemoryTimestamp('highestNow', memory.highestNow ?? null);

  const invalid = (reason: InvalidReason): LicenseEvaluation => ({ state: 'INVALID', reason });

  // 1. Shape.
  if (!isRecord(envelope) || envelope.format !== 1) return invalid('bad_format');
  if (typeof envelope.key_id !== 'string' || typeof envelope.signature !== 'string') {
    return invalid('bad_format');
  }
  if (licensePayloadProblem(envelope.payload) !== null) return invalid('bad_format');
  const payload = envelope.payload as LicensePayload;

  // 1b. A trusted key set past its own end is not trust any more: refetch a newer one.
  if (keySetExpired(keySet, nowMs)) return invalid('expired_keyset');

  // 2. Key active at the moment of issue.
  const issuedMs = parseUtc(payload.issued_at);
  if (Number.isNaN(issuedMs)) return invalid('unknown_key');
  const key = findKey(keySet, envelope.key_id, new Date(issuedMs));
  if (key === null) return invalid('unknown_key');

  // 3. Signature.
  if (!verifyPayloadSignature(payload, envelope.signature, key.public_key)) {
    return invalid('bad_signature');
  }

  // 4. Installation binding.
  if (payload.installation_id !== installationId) return invalid('wrong_installation');

  // 5. Revision rollback.
  if (payload.revision < memory.highestRevision) return invalid('stale_revision');

  // 6. Dates. Written as positive checks so NaN falls into the error branch. The span
  // bound is what limits a licence minted with a retired or leaked key (see findKey).
  const validMs = parseUtc(payload.valid_until);
  const graceMs = parseUtc(payload.grace_until);
  if (!(validMs <= graceMs)) return invalid('bad_dates');
  if (!(graceMs - issuedMs <= maxSpan)) return invalid('bad_dates');

  // 7. Clock rollback against everything trustworthy we have seen.
  const reference = Math.max(issuedMs, memoryIssuedMs, memoryServerMs, memoryNowMs);
  if (!(nowMs >= reference - tolerance)) return invalid('clock_rollback');

  // 8. State.
  let state: 'VALID' | 'GRACE' | 'EXPIRED';
  if (payload.subscription_status === 'suspended' || payload.subscription_status === 'cancelled') {
    state = 'EXPIRED';
  } else if (nowMs <= validMs) {
    state = 'VALID';
  } else if (nowMs <= graceMs) {
    state = 'GRACE';
  } else {
    state = 'EXPIRED';
  }

  // 9. Memory. lastServerTime is filled by the transport from server responses.
  return {
    state,
    payload,
    memory: {
      highestRevision: Math.max(memory.highestRevision, payload.revision),
      maxIssuedAt: memoryIssuedMs > issuedMs ? memory.maxIssuedAt : payload.issued_at,
      lastServerTime: memory.lastServerTime,
      // Capped at grace_until: a clock that was once far ahead cannot lock a licence past its own end.
      highestNow: new Date(Math.max(memoryNowMs, Math.min(nowMs, graceMs))).toISOString(),
    },
  };
}
