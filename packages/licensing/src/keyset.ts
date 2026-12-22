import { fromBase64Url } from './base64url.js';
import { signPayload, verifyPayloadSignature } from './signing.js';
import { parseUtc } from './timestamp.js';
import type { KeySet, KeySetPayload, PublicKeyEntry, SignedKeySet, Signer } from './types.js';
import { isRecord, keySetPayloadProblem } from './validate.js';

export type { KeySet, KeySetPayload, PublicKeyEntry, SignedKeySet } from './types.js';

/**
 * Finds the key that was active at `at`, bounds inclusive. Keys are bound to a
 * moment (the licence's issued_at), so a key whose active_until has passed stops
 * validating licences issued after that instant and a not-yet-active key cannot
 * validate older ones.
 *
 * Retirement is NOT revocation: a retired key still validates everything stamped
 * inside its window, and issued_at is chosen by whoever holds the key. A compromised
 * key must be dropped from the set, never just given an active_until. The licence
 * span limit in evaluateLicense bounds how long a backdated licence can run.
 */
export function findKey(keySet: KeySet, keyId: string, at: Date): PublicKeyEntry | null {
  const t = at.getTime();
  // An unparsable instant must not match anything; NaN fails every comparison below,
  // but saying so explicitly keeps that from depending on how the checks are written.
  if (Number.isNaN(t)) return null;
  for (const entry of keySet.keys) {
    if (entry.key_id !== keyId) continue;
    // parseUtc, not Date.parse: a malformed bound in a host-supplied initial set must
    // match nothing instead of whatever a lenient parser makes of it.
    const from = parseUtc(entry.active_from);
    const until = entry.active_until === null ? Infinity : parseUtc(entry.active_until);
    if (from <= t && t <= until) return entry;
  }
  return null;
}

/**
 * Signs a key set after checking it against acceptKeySet's structural rules, plus
 * two the verifier cannot check: at least one key must be open-ended, because only
 * an open-ended key can sign the next set (SPEC 5.1 rule 4), and every public_key must
 * decode canonically to 32 bytes. Throws TypeError.
 */
export function signKeySet(payload: KeySetPayload, signer: Signer): SignedKeySet {
  const problem = keySetPayloadProblem(payload);
  if (problem) throw new TypeError(`signKeySet: ${problem}`);
  if (!payload.keys.some((k) => k.active_until === null)) {
    throw new TypeError('signKeySet: no key is open-ended, so no later set could be accepted');
  }
  // Signer-side only: acceptKeySet never decodes public_key, so a malformed open-ended
  // key would be accepted fleet-wide (the previous signer vouches for it) and every
  // later set and licence under that key_id would then fail verification, bricking
  // rotation. Catching it here is the only place it can be caught.
  for (const k of payload.keys) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = fromBase64Url(k.public_key);
    } catch {
      // falls through to the shared error below
    }
    if (bytes === null || bytes.length !== 32) {
      throw new TypeError(
        `signKeySet: public_key of "${k.key_id}" is not a canonical base64url encoding of 32 bytes`
      );
    }
  }
  return signPayload(payload, signer);
}

export type KeySetRejection = 'bad_format' | 'unknown_key' | 'bad_signature' | 'stale_keyset' | 'expired_keyset';

/** Whether `keySet` has an `expires_at` that `nowMs` has reached. A malformed stored value counts as expired (fail closed). */
export function keySetExpired(keySet: KeySet, nowMs: number): boolean {
  if (keySet.expires_at === undefined) return false;
  const at = typeof keySet.expires_at === 'string' ? parseUtc(keySet.expires_at) : NaN;
  return !(nowMs < at);
}

export type KeySetAcceptance =
  | { ok: true; keySet: KeySet }
  | { ok: false; reason: KeySetRejection };

/**
 * Accepts a new key set only if its signing key is in the currently trusted set,
 * active at the set's issued_at, AND open-ended there (active_until === null), the
 * signature verifies, and the set is strictly newer than the trusted one. A key
 * that carries an end date is retiring; if it could still sign sets, whoever holds
 * it could backdate a set into its window. A leaked current (open-ended) key stays
 * fully trusted until a set that drops it is accepted; nothing here protects
 * against that. The accepted set replaces the trusted one entirely: a key missing
 * from it is revoked, and its issued_at becomes the bar the next set must clear.
 *
 * Throws TypeError when `trusted.issued_at` is not a UTC timestamp: the host's
 * stored trust is corrupt, and comparing against NaN would switch the replay
 * guard off.
 */
export function acceptKeySet(signed: unknown, trusted: KeySet, now?: Date): KeySetAcceptance {
  const nowMs = now === undefined ? undefined : Date.prototype.getTime.call(now);
  if (nowMs !== undefined && Number.isNaN(nowMs)) throw new TypeError('now is an invalid Date');
  const trustedMs = typeof trusted.issued_at === 'string' ? parseUtc(trusted.issued_at) : NaN;
  if (Number.isNaN(trustedMs)) {
    throw new TypeError('trusted.issued_at is not a UTC ISO 8601 timestamp');
  }
  const bad = (reason: KeySetRejection): KeySetAcceptance => ({ ok: false, reason });

  // Rules 1-3: shape.
  if (!isRecord(signed) || signed.format !== 1) return bad('bad_format');
  if (typeof signed.key_id !== 'string' || typeof signed.signature !== 'string') {
    return bad('bad_format');
  }
  const payload = signed.payload;
  if (keySetPayloadProblem(payload) !== null) return bad('bad_format');
  const valid = payload as KeySetPayload;
  const issuedMs = parseUtc(valid.issued_at);

  // Rule 4: an open-ended trusted key, active at the set's issued_at.
  const key = findKey(trusted, signed.key_id, new Date(issuedMs));
  if (key === null || key.active_until !== null) return bad('unknown_key');

  // Rule 5: signature.
  if (!verifyPayloadSignature(payload, signed.signature, key.public_key)) {
    return bad('bad_signature');
  }

  // Rule 6: strictly newer. Checked after the signature so this reason is only ever
  // reported for an authentic set, i.e. a genuine replay. Equal is stale: it is the
  // same set again, or a second set issued in the same instant.
  if (!(issuedMs > trustedMs)) return bad('stale_keyset');

  // Only when a clock is given: the walk over a chain of sets passes none, because an old set in the chain may be
  // past its end while a later one is current; the verifiers refuse an expired final set (expired_keyset).
  // The TRUSTED set's own expiry is never looked at here: an expired set must still be able to accept its successor.
  if (nowMs !== undefined && valid.expires_at !== undefined && !(nowMs < parseUtc(valid.expires_at))) return bad('expired_keyset');

  return { ok: true, keySet: valid.expires_at === undefined ? { issued_at: valid.issued_at, keys: valid.keys } : { issued_at: valid.issued_at, keys: valid.keys, expires_at: valid.expires_at } };
}
