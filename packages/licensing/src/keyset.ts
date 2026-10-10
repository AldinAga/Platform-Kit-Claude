import { signPayload, verifyPayloadSignature } from './signing.js';
import { parseUtc } from './timestamp.js';
import type { Signer } from './types.js';

export interface PublicKeyEntry {
  key_id: string;
  public_key: string;
  active_from: string;
  active_until: string | null;
}

export interface KeySet {
  keys: PublicKeyEntry[];
}

/**
 * Finds the key that was active at `at`, bounds inclusive. Keys are bound to a
 * moment (the licence's issued_at) so a retired key cannot validate licences
 * issued after its retirement, and a not-yet-active key cannot validate older ones.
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

export interface KeySetPayload {
  issued_at: string;
  keys: PublicKeyEntry[];
}

export interface SignedKeySet {
  format: 1;
  key_id: string;
  payload: KeySetPayload;
  signature: string;
}

export function signKeySet(payload: KeySetPayload, signer: Signer): SignedKeySet {
  return signPayload(payload, signer);
}

export type KeySetAcceptance =
  | { ok: true; keySet: KeySet }
  | { ok: false; reason: 'bad_format' | 'unknown_key' | 'bad_signature' };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// Dates inside entries are checked too: a malformed active_from/active_until would be
// stored as trusted and then silently make findKey match nothing (or everything).
function isKeyEntry(v: unknown): v is PublicKeyEntry {
  if (!isRecord(v)) return false;
  if (typeof v.key_id !== 'string' || typeof v.public_key !== 'string') return false;
  if (typeof v.active_from !== 'string' || Number.isNaN(parseUtc(v.active_from))) return false;
  if (v.active_until === null) return true;
  return typeof v.active_until === 'string' && !Number.isNaN(parseUtc(v.active_until));
}

/**
 * Accepts a new key set only if its signing key is in the currently trusted set,
 * active at the set's issued_at, AND open-ended there (active_until === null). A key
 * that carries an end date is retiring; if it could still sign sets, whoever holds it
 * could backdate a set into its window. A leaked current (open-ended) key stays fully
 * trusted until a set that drops it is accepted; nothing here protects against that.
 * The accepted set replaces the trusted one entirely: a key missing from it is revoked.
 */
export function acceptKeySet(signed: unknown, trusted: KeySet): KeySetAcceptance {
  const bad = (reason: 'bad_format' | 'unknown_key' | 'bad_signature'): KeySetAcceptance => ({
    ok: false,
    reason,
  });
  if (!isRecord(signed) || signed.format !== 1) return bad('bad_format');
  if (typeof signed.key_id !== 'string' || typeof signed.signature !== 'string') {
    return bad('bad_format');
  }
  const payload = signed.payload;
  if (!isRecord(payload) || typeof payload.issued_at !== 'string') return bad('bad_format');
  const issuedMs = parseUtc(payload.issued_at);
  if (Number.isNaN(issuedMs)) return bad('bad_format');
  if (!Array.isArray(payload.keys) || !payload.keys.every(isKeyEntry)) return bad('bad_format');
  // An empty set would revoke every key and leave the installation unable to ever
  // accept another set; a reversed window can never match; a duplicate key_id makes
  // findKey's answer depend on entry order. All three are publisher mistakes that
  // must not be installed as trust.
  if (payload.keys.length === 0) return bad('bad_format');
  const seen = new Set<string>();
  for (const entry of payload.keys) {
    if (seen.has(entry.key_id)) return bad('bad_format');
    seen.add(entry.key_id);
    if (entry.active_until !== null && parseUtc(entry.active_from) > parseUtc(entry.active_until)) {
      return bad('bad_format');
    }
  }

  const key = findKey(trusted, signed.key_id, new Date(issuedMs));
  if (key === null || key.active_until !== null) return bad('unknown_key');
  if (!verifyPayloadSignature(payload, signed.signature, key.public_key)) {
    return bad('bad_signature');
  }
  return { ok: true, keySet: { keys: payload.keys } };
}
