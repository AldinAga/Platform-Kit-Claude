import { findKey, type KeySet } from './keyset.js';
import { verifyPayloadSignature } from './signing.js';
import type { LicensePayload } from './types.js';

export type LicenseState = 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID';
export type InvalidReason =
  | 'bad_format'
  | 'unknown_key'
  | 'bad_signature'
  | 'wrong_installation'
  | 'stale_revision'
  | 'bad_dates'
  | 'clock_rollback';

export interface VerifierMemory {
  highestRevision: number;
  maxIssuedAt: string | null;
  lastServerTime: string | null;
}

export const EMPTY_MEMORY: VerifierMemory = {
  highestRevision: 0,
  maxIssuedAt: null,
  lastServerTime: null,
};

export interface EvaluateInput {
  envelope: unknown;
  installationId: string;
  keySet: KeySet;
  memory: VerifierMemory;
  now: Date;
  clockToleranceMs?: number;
}

export type LicenseEvaluation =
  | { state: 'INVALID'; reason: InvalidReason }
  | { state: 'VALID' | 'GRACE' | 'EXPIRED'; payload: LicensePayload; memory: VerifierMemory };

const DEFAULT_CLOCK_TOLERANCE_MS = 600_000;

// Zone-less timestamps are parsed as local time by Date.parse, which would make
// the verdict depend on the machine's time zone; only explicit UTC is accepted.
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const STATUSES = ['trial', 'active', 'past_due', 'suspended', 'cancelled'];
const EXPIRY_MODES = ['hard_lock', 'safe_mode'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPayload(v: unknown): v is LicensePayload {
  if (!isRecord(v)) return false;
  const strings = [
    'license_id',
    'client_id',
    'product',
    'installation_id',
    'issued_at',
    'valid_until',
    'grace_until',
  ];
  if (!strings.every((k) => typeof v[k] === 'string')) return false;
  if (typeof v.revision !== 'number' || !Number.isFinite(v.revision)) return false;
  if (typeof v.subscription_status !== 'string' || !STATUSES.includes(v.subscription_status)) {
    return false;
  }
  if (typeof v.expiry_mode !== 'string' || !EXPIRY_MODES.includes(v.expiry_mode)) return false;
  if (!Array.isArray(v.modules) || !v.modules.every((m) => typeof m === 'string')) return false;
  if (!isRecord(v.limits)) return false;
  if (!Object.values(v.limits).every((n) => n === null || typeof n === 'number')) return false;
  return isRecord(v.claims);
}

/** Parses a strict UTC timestamp; NaN when the shape or the calendar date is wrong. */
function parseUtc(s: string): number {
  return UTC_TIMESTAMP.test(s) ? Date.parse(s) : NaN;
}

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
  const nowMs = now.getTime();
  if (Number.isNaN(nowMs)) throw new TypeError('now is an invalid Date');
  const memoryIssuedMs = checkMemoryTimestamp('maxIssuedAt', memory.maxIssuedAt);
  const memoryServerMs = checkMemoryTimestamp('lastServerTime', memory.lastServerTime);

  const invalid = (reason: InvalidReason): LicenseEvaluation => ({ state: 'INVALID', reason });

  // 1. Shape.
  if (!isRecord(envelope) || envelope.format !== 1) return invalid('bad_format');
  if (typeof envelope.key_id !== 'string' || typeof envelope.signature !== 'string') {
    return invalid('bad_format');
  }
  const payload = envelope.payload;
  if (!isPayload(payload)) return invalid('bad_format');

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

  // 6. Dates. Written as a positive check so NaN falls into the error branch.
  const validMs = parseUtc(payload.valid_until);
  const graceMs = parseUtc(payload.grace_until);
  if (!(validMs <= graceMs)) return invalid('bad_dates');

  // 7. Clock rollback against everything trustworthy we have seen.
  const reference = Math.max(issuedMs, memoryIssuedMs, memoryServerMs);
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
    },
  };
}
