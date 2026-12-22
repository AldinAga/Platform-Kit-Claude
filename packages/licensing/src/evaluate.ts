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
   * Local clock watermark: the highest clock reading of a successful evaluation, capped at 1 ms after that
   * licence's grace_until, and written at most once per WATERMARK_STEP_MS of progress (or on reaching the cap).
   * Optional: memory saved by an older version has none. Without it, setting the clock back after expiry
   * (offline, no server time) would revive the licence. Never falls, except on a newer licence (issued_at above
   * maxIssuedAt) or through acceptTrustedTime.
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

/** The watermark moves at most once per hour of clock progress (one store write), so it lags the clock by under this. */
export const WATERMARK_STEP_MS = 3_600_000;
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
  // A licence issued after everything seen before is signed proof of the real time: it ends a watermark that a
  // clock set far ahead (or an NTP correction) left too high. It cannot be forged offline. It also only arrives online:
  // the hub re-signs on a licence GET (not on a heartbeat) once the stored licence is over an hour old, so a connected
  // client gets a fresh issued_at about an hour after its next download; an offline one cannot recover.
  const fresh = issuedMs > memoryIssuedMs;
  const watermarkMs = fresh ? -Infinity : memoryNowMs;
  const reference = Math.max(issuedMs, memoryIssuedMs, memoryServerMs, watermarkMs);
  if (!(nowMs >= reference - tolerance)) return invalid('clock_rollback');

  // 8. State. Read at the later of the clock and the watermark, so a clock set back by less than the tolerance
  // cannot make a state better than it already was.
  const stateMs = Math.max(nowMs, watermarkMs);
  let state: 'VALID' | 'GRACE' | 'EXPIRED';
  if (payload.subscription_status === 'suspended' || payload.subscription_status === 'cancelled') {
    state = 'EXPIRED';
  } else if (stateMs <= validMs) {
    state = 'VALID';
  } else if (stateMs <= graceMs) {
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
      highestNow: nextWatermark(memory.highestNow, watermarkMs, nowMs, graceMs),
    },
  };
}

// Cap 1 ms past grace_until: once the cap is written the licence is EXPIRED and a clock set back never reads GRACE
// again, and a clock that was once far ahead cannot lock the licence beyond its own end. Limit of the protection: the
// cap is written only by an evaluation that sees the clock at or past it, and other writes only every WATERMARK_STEP_MS,
// so a clock that is put back before each such evaluation (about every 69 min) never stores the watermark.
function nextWatermark(stored: string | null | undefined, baseMs: number, nowMs: number, graceMs: number): string | null {
  const cap = graceMs + 1;
  const candidate = Math.min(nowMs, cap);
  if (candidate > baseMs && (baseMs === -Infinity || candidate === cap || candidate - baseMs >= WATERMARK_STEP_MS)) {
    return new Date(candidate).toISOString();
  }
  // Not written: keep what was stored (a fresh licence with nothing to write cannot happen: base is -Infinity).
  return stored ?? null;
}

/**
 * Lowers the watermark to a time the caller has PROVEN: the `issued_at` of a signed licence-check answer that
 * `verifySignedLicenseCheck` accepted (its nonce is the one just sent, so it is the real time within the skew),
 * never the local clock or an unsigned server header. Recovery after a clock was set far ahead or corrected back.
 * Memory without a watermark, or with one at or below the given time, is returned as it is, and so is memory whose
 * `maxIssuedAt` is later than the given time.
 */
export function acceptTrustedTime(memory: VerifierMemory, trustedTime: string): VerifierMemory {
  const trustedMs = parseUtc(trustedTime);
  if (Number.isNaN(trustedMs)) throw new TypeError('trustedTime is not a UTC ISO 8601 timestamp');
  const markMs = checkMemoryTimestamp('highestNow', memory.highestNow ?? null);
  // A time before the newest licence ever seen cannot be the real time (that licence was signed then): refuse it, so a
  // stale or replayed answer cannot pull the watermark below what the licences already prove.
  const issuedMs = checkMemoryTimestamp('maxIssuedAt', memory.maxIssuedAt);
  if (trustedMs < issuedMs) return memory;
  return markMs > trustedMs ? { ...memory, highestNow: trustedTime } : memory;
}
