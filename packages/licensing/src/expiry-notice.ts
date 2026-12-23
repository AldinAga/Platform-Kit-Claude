import { parseUtc } from './timestamp.js';
import type { LicensePayload } from './types.js';

export type ExpiryNoticeCode = 'ok' | 'expiring_soon' | 'in_grace' | 'grace_ending_soon' | 'expired';

export interface ExpiryNotice {
  code: ExpiryNoticeCode;
  /** Ms to the end of the current phase: valid_until for ok/expiring_soon, grace_until for the grace codes, 0 for expired. */
  msRemaining: number;
  /** The threshold that applied to this answer (the one for the current phase; 0 for expired). */
  thresholdMs: number;
}

export interface ExpiryNoticeOptions {
  /** `expiring_soon` when VALID and valid_until is at most this far away. Default 7 days. */
  expiringSoonMs?: number;
  /** `grace_ending_soon` when in grace and grace_until is at most this far away. Default 24 hours. */
  graceEndingSoonMs?: number;
}

export const DEFAULT_EXPIRING_SOON_MS = 604_800_000;
export const DEFAULT_GRACE_ENDING_SOON_MS = 86_400_000;

/**
 * Display helper only, never an access decision: the decision stays `evaluateLicense().state`. Call it with the
 * payload of a VALID, GRACE or EXPIRED evaluation and the same time that evaluation used (a caller that keeps
 * `memory.highestNow` should pass the later of the two, as rule 8 does). Boundaries match SPEC 6: the instant
 * valid_until is still valid, the instant grace_until is still grace. Suspended or cancelled is `expired`.
 */
export function licenseExpiryNotice(
  payload: Pick<LicensePayload, 'valid_until' | 'grace_until' | 'subscription_status'>,
  now: Date,
  options: ExpiryNoticeOptions = {}
): ExpiryNotice {
  const soon = options.expiringSoonMs ?? DEFAULT_EXPIRING_SOON_MS;
  const graceSoon = options.graceEndingSoonMs ?? DEFAULT_GRACE_ENDING_SOON_MS;
  for (const v of [soon, graceSoon]) {
    if (!Number.isSafeInteger(v) || v < 0) throw new TypeError('threshold is not a non-negative safe integer');
  }
  const nowMs = now.getTime();
  const validMs = parseUtc(payload.valid_until);
  const graceMs = parseUtc(payload.grace_until);
  if (Number.isNaN(nowMs)) throw new TypeError('now is an invalid Date');
  if (Number.isNaN(validMs) || Number.isNaN(graceMs)) throw new TypeError('payload dates are not UTC ISO 8601 timestamps');

  if (payload.subscription_status === 'suspended' || payload.subscription_status === 'cancelled') {
    return { code: 'expired', msRemaining: 0, thresholdMs: 0 };
  }
  if (nowMs <= validMs) {
    const msRemaining = validMs - nowMs;
    return { code: msRemaining <= soon ? 'expiring_soon' : 'ok', msRemaining, thresholdMs: soon };
  }
  if (nowMs <= graceMs) {
    const msRemaining = graceMs - nowMs;
    return { code: msRemaining <= graceSoon ? 'grace_ending_soon' : 'in_grace', msRemaining, thresholdMs: graceSoon };
  }
  return { code: 'expired', msRemaining: 0, thresholdMs: 0 };
}
