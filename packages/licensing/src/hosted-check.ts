// Client side of the Central Admin's key and licence-check endpoints, without a transport:
// the caller supplies the HTTP (auth, TLS, timeouts, JSON parsing) and gets one outcome back.
// Built from the copies in the POS gateway (licence-client, key chain) and the hotel hub
// (key-chain.ts); the contract is Admin Panel docs/contracts/signed-license-check.md.
// @author Ald1n <https://ald1n.com>
import { randomBytes } from 'node:crypto';
import { toBase64Url } from './base64url.js';
import { acceptKeySet } from './keyset.js';
import type { KeySet } from './keyset.js';
import { verifySignedLicenseCheck } from './license-check.js';
import type { LicenseCheckPayload, LicenseCheckRejection } from './license-check.js';
import { MAX_CLOCK_SKEW_MS } from './request-signature.js';
import { isNonNegativeSafeInteger, isRecord } from './validate.js';

/** Upper bound on `GET /v1/keys?since=` pages walked in one go. */
export const MAX_KEY_PAGES = 10;
/** Sets read from one page; a longer page is a bad response, not a reason to copy without limit. */
export const MAX_SETS_PER_PAGE = 100;

/**
 * The key sets in a `GET /v1/keys` body: `{ keySets: [...] }` for `?since=`, or one bare signed
 * set for the call without `since`. Anything else is null. The sets are not checked here: only
 * acceptKeySet decides what is trusted.
 */
export function parseKeySetsResponse(body: unknown): unknown[] | null {
  if (!isRecord(body)) return null;
  if (Array.isArray(body.keySets)) return body.keySets;
  if (typeof body.key_id === 'string' && isRecord(body.payload)) return [body];
  return null;
}

export type KeyChainStop = 'complete' | 'no_progress' | 'refused' | 'bad_response' | 'fetch_failed' | 'page_limit';

export interface KeyChainResult {
  /** The set to trust after the walk: `start` plus whatever chained. */
  trusted: KeySet;
  /** The accepted sets, in order, for the caller to store. */
  accepted: unknown[];
  stopped: KeyChainStop;
  /** Why it stopped, for `refused` (the acceptKeySet reason) and `fetch_failed` (the error text). */
  detail?: string;
}

/** One step: `set` accepted against `trusted`; never throws (a corrupt trusted set is a refusal). */
function acceptNext(set: unknown, trusted: KeySet): { ok: true; keySet: KeySet } | { ok: false; reason: string } {
  try {
    const a = acceptKeySet(set, trusted);
    return a.ok ? { ok: true, keySet: a.keySet } : { ok: false, reason: a.reason };
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message ?? 'error' };
  }
}

/**
 * Walks `GET /v1/keys?since=<trusted.issued_at>` from `start`, accepting sets strictly in order.
 * `stale_keyset` (authentic, nothing new) is skipped; any other refusal stops the walk, and so does
 * a page that brings nothing new. A failing `fetchSince` ends the walk with what was accepted so
 * far (`fetch_failed`). `fetchSince` returns the parsed JSON body of the response.
 */
export async function walkKeyChain(input: {
  fetchSince: (issuedAt: string) => Promise<unknown>;
  start: KeySet;
  maxPages?: number;
}): Promise<KeyChainResult> {
  let trusted = input.start;
  const accepted: unknown[] = [];
  if (input.maxPages !== undefined && (typeof input.maxPages !== 'number' || Number.isNaN(input.maxPages))) {
    throw new TypeError('walkKeyChain: maxPages must be a number');
  }
  // 0, negative and Infinity are clamped: at least one page, never more than MAX_KEY_PAGES.
  const pages = Math.min(Math.max(1, Math.floor(input.maxPages ?? MAX_KEY_PAGES)), MAX_KEY_PAGES);
  for (let page = 0; page < pages; page++) {
    let sets: unknown[] | null;
    try {
      sets = parseKeySetsResponse(await input.fetchSince(trusted.issued_at));
    } catch (e) {
      return { trusted, accepted, stopped: 'fetch_failed', detail: (e as Error)?.message };
    }
    if (!sets || sets.length > MAX_SETS_PER_PAGE) return { trusted, accepted, stopped: 'bad_response' };
    let progressed = false;
    for (const set of sets) {
      const step = acceptNext(set, trusted);
      if (step.ok) {
        trusted = step.keySet;
        accepted.push(set);
        progressed = true;
      } else if (step.reason !== 'stale_keyset') {
        return { trusted, accepted, stopped: 'refused', detail: step.reason };
      }
    }
    if (!progressed) return { trusted, accepted, stopped: accepted.length ? 'complete' : 'no_progress' };
  }
  return { trusted, accepted, stopped: 'page_limit' };
}

/** What the licence-check call comes to. The caller grants modules only for `active`. */
export type LicenseCheckOutcome =
  /** Genuine, fresh, about this request, and the licence is active: use payload.modules and limits. */
  | { state: 'active'; payload: LicenseCheckPayload; keySet: KeySet }
  /** Genuine answer, no licence: payload.result is expired, suspended or none. */
  | { state: 'inactive'; payload: LicenseCheckPayload; keySet: KeySet }
  /** Genuine answer that says the centre could not tell (result error): treat as an outage, hold state. */
  | { state: 'outage'; payload: LicenseCheckPayload; keySet: KeySet }
  /** Not trusted: grant nothing, and do not read it as a verdict either way. */
  | {
      state: 'rejected';
      reason: LicenseCheckRejection;
      keySet: KeySet;
      /**
       * Only for `unknown_key` and `expired_keyset` (a trusted set past its own end; `expired_keyset` here means no newer one was found): `fetch_failed` when the key source could not be read (an outage, hold
       * state), `unknown_key` when the key is still unknown after the keys were read, or none were
       * offered (an alarm: an answer signed by a key outside the trusted chain).
       */
      detail?: 'fetch_failed' | 'unknown_key' | 'expired_keyset';
    };

export interface CheckLicenseInput {
  /**
   * Sends POST /v1/licenses/check with this body and returns the parsed JSON of the answer.
   * Auth, TLS and timeout are the caller's. It MUST throw on a non-2xx answer, with the status
   * class the caller can tell apart (401/403 is an alarm, 429 a back-off, 5xx an outage): an error
   * body returned as the answer would be read as `rejected: missing_signed`. A throw propagates.
   * Parse the JSON with the JSON of your own realm (res.text() then JSON.parse).
   */
  request: (body: { clientId: string; installationId?: string; nonce: string }) => Promise<unknown>;
  /** The key set trusted now. */
  keySet: KeySet;
  product: string;
  clientId: string;
  /** Empty string is the same as absent. */
  installationId?: string | null;
  /** Called after the answer arrives (and once before the request, to refuse a bad clock early). Defaults to the system clock. */
  now?: () => Date;
  /**
   * After an `unknown_key` (a rotation not seen yet): returns the body of `GET /v1/keys?since=`.
   * The sets are walked and accepted with acceptKeySet from `keySet` (walkKeyChain), so the trust
   * only moves forward along the signed chain; the check is then verified once more with the
   * result. The answer is not requested again.
   */
  fetchKeys?: (since: string) => Promise<unknown>;
  skewMs?: number;
}

const checkTypeError = (message: string) => new TypeError(`checkLicense: ${message}`);

/**
 * One licence check: fresh nonce, request, verify, classify. Everything comes from the signed
 * payload; the unsigned top-level fields of the answer are never read. A bad configuration
 * (`now`, `skewMs`, empty product or client) throws TypeError before any request, so it cannot be
 * read as an outage. The returned `keySet` is either the input or a strictly newer accepted one:
 * store it only if its issued_at is newer than what is stored (concurrent calls).
 */
export async function checkLicense(input: CheckLicenseInput): Promise<LicenseCheckOutcome> {
  const clock = input.now ?? (() => new Date());
  try {
    if (Number.isNaN(Date.prototype.getTime.call(clock()))) throw new Error();
  } catch {
    throw checkTypeError('now must return a valid Date');
  }
  if (input.skewMs !== undefined && (!isNonNegativeSafeInteger(input.skewMs) || input.skewMs > MAX_CLOCK_SKEW_MS)) {
    throw checkTypeError('skewMs must be an integer from 0 to MAX_CLOCK_SKEW_MS');
  }
  if (!input.product || !input.clientId) throw checkTypeError('product and clientId are required');
  const installationId = input.installationId || null;
  const nonce = toBase64Url(randomBytes(16));
  const body: { clientId: string; installationId?: string; nonce: string } = { clientId: input.clientId, nonce };
  if (installationId) body.installationId = installationId;
  const answer = await input.request(body);
  const signed = isRecord(answer) ? answer.signed : undefined;
  const expected = { product: input.product, clientId: input.clientId, installationId, nonce };
  const now = clock();
  let keySet = input.keySet;
  const verify = () => verifySignedLicenseCheck({ signed, keySet, expected, now, skewMs: input.skewMs });
  let verdict = verify();
  let fetchFailed = false;
  if (!verdict.ok && (verdict.reason === 'unknown_key' || verdict.reason === 'expired_keyset') && input.fetchKeys) {
    const walked = await walkKeyChain({ start: keySet, fetchSince: input.fetchKeys });
    // A body that cannot be read is the key source failing too, not a verdict about the key.
    fetchFailed = walked.stopped === 'fetch_failed' || walked.stopped === 'bad_response';
    if (walked.accepted.length > 0) {
      keySet = walked.trusted;
      verdict = verify();
    }
  }
  if (!verdict.ok) {
    if (verdict.reason !== 'unknown_key' && verdict.reason !== 'expired_keyset') return { state: 'rejected', reason: verdict.reason, keySet };
    return { state: 'rejected', reason: verdict.reason, keySet, detail: fetchFailed ? 'fetch_failed' : verdict.reason };
  }
  const { payload } = verdict;
  if (payload.result === 'active') return { state: 'active', payload, keySet };
  if (payload.result === 'error') return { state: 'outage', payload, keySet };
  return { state: 'inactive', payload, keySet };
}
