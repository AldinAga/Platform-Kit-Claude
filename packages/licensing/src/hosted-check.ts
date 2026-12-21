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
import { isRecord } from './validate.js';

/** Upper bound on `GET /v1/keys?since=` pages walked in one go. */
export const MAX_KEY_PAGES = 10;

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
  const pages = input.maxPages ?? MAX_KEY_PAGES;
  for (let page = 0; page < pages; page++) {
    let sets: unknown[] | null;
    try {
      sets = parseKeySetsResponse(await input.fetchSince(trusted.issued_at));
    } catch (e) {
      return { trusted, accepted, stopped: 'fetch_failed', detail: (e as Error)?.message };
    }
    if (!sets) return { trusted, accepted, stopped: 'bad_response' };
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
  | { state: 'rejected'; reason: LicenseCheckRejection; keySet: KeySet };

export interface CheckLicenseInput {
  /**
   * Sends POST /v1/licenses/check with this body and returns the parsed JSON of the answer. Auth,
   * TLS, timeout and errors are the caller's: a throw propagates (an unreachable centre is not an
   * answer). Parse the JSON with the JSON of your own realm (res.text() then JSON.parse).
   */
  request: (body: { clientId: string; installationId?: string; nonce: string }) => Promise<unknown>;
  /** The key set trusted now. The one used is returned in the outcome, to store if it changed. */
  keySet: KeySet;
  product: string;
  clientId: string;
  installationId?: string | null;
  /** Called after the answer arrives. Defaults to the system clock. */
  now?: () => Date;
  /**
   * After an `unknown_key` (a rotation the caller has not seen): refetch and accept the key sets
   * (walkKeyChain) and return the new trusted set, or null. The check is verified once more with
   * it; the answer is not requested again.
   */
  refreshKeys?: () => Promise<KeySet | null>;
  skewMs?: number;
}

/**
 * One licence check: fresh nonce, request, verify, classify. Everything comes from the signed
 * payload; the unsigned top-level fields of the answer are never read.
 */
export async function checkLicense(input: CheckLicenseInput): Promise<LicenseCheckOutcome> {
  const nonce = toBase64Url(randomBytes(16));
  const body: { clientId: string; installationId?: string; nonce: string } = { clientId: input.clientId, nonce };
  if (input.installationId) body.installationId = input.installationId;
  const answer = await input.request(body);
  const signed = isRecord(answer) ? answer.signed : undefined;
  const expected = { product: input.product, clientId: input.clientId, installationId: input.installationId ?? null, nonce };
  const now = (input.now ?? (() => new Date()))();
  let keySet = input.keySet;
  const verify = () => verifySignedLicenseCheck({ signed, keySet, expected, now, skewMs: input.skewMs });
  let verdict = verify();
  if (!verdict.ok && verdict.reason === 'unknown_key' && input.refreshKeys) {
    const fresh = await input.refreshKeys();
    if (fresh) {
      keySet = fresh;
      verdict = verify();
    }
  }
  if (!verdict.ok) return { state: 'rejected', reason: verdict.reason, keySet };
  const { payload } = verdict;
  if (payload.result === 'active') return { state: 'active', payload, keySet };
  if (payload.result === 'error') return { state: 'outage', payload, keySet };
  return { state: 'inactive', payload, keySet };
}
