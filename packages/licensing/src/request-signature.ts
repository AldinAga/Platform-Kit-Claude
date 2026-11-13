import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { fromBase64Url, toBase64Url } from './base64url.js';

// The request-signing scheme installations use towards Centralni admin (SPEC
// "Potpisani zahtevi"). It lives in the SDK because the server and every product
// have to produce the same bytes; two copies would drift. This was moved here
// from the Admin Panel's installation API unchanged in behaviour.

export const HEADER_INSTALLATION_ID = 'x-installation-id';
export const HEADER_TIMESTAMP = 'x-timestamp';
export const HEADER_NONCE = 'x-nonce';
export const HEADER_SIGNATURE = 'x-signature';

// A request is accepted only within this distance of the server's clock, in
// either direction, so a captured request stays replayable for up to twice
// this long (it is valid from timestamp-skew to timestamp+skew). The nonce
// table is pruned after NONCE_RETENTION_MS, which must therefore exceed
// 2 * MAX_CLOCK_SKEW_MS (unit-tested) or a replay near the end of that span
// would find its nonce already gone. 15 min leaves 5 min of margin over the 10.
export const MAX_CLOCK_SKEW_MS = 300_000;
export const NONCE_RETENTION_MS = 900_000;

// ISO 8601 UTC with a literal Z; fractional seconds optional. Anything else
// (offsets, local times, date-only) is refused rather than guessed at, since
// both sides sign the header text verbatim.
export const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export interface RequestParts {
  method: string;
  // The raw request target exactly as sent: path plus query string, with no
  // normalisation (Express req.originalUrl).
  pathWithQuery: string;
  // The X-Timestamp header text, verbatim.
  timestamp: string;
  nonce: string;
  // The raw body bytes (a string is taken as UTF-8); empty for a request without a body.
  body: Uint8Array | string;
}

export type SignedRequestHeaders = {
  'X-Installation-Id': string;
  'X-Timestamp': string;
  'X-Nonce': string;
  'X-Signature': string;
};

function sha256Hex(body: Uint8Array | string): string {
  return createHash('sha256').update(body).digest('hex');
}

// Five lines joined by "\n", no trailing newline. The method is upper-cased so
// the string does not depend on how a client library spells it.
export function canonicalRequest(parts: RequestParts): string {
  return [parts.method.toUpperCase(), parts.pathWithQuery, parts.timestamp, parts.nonce, sha256Hex(parts.body)].join('\n');
}

// DER prefixes of Ed25519 PKCS#8 (the 32 seed bytes follow) and
// SubjectPublicKeyInfo (the 32 raw key bytes follow).
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * Builds the four headers for one request. `privateKey` is the raw 32-byte
 * Ed25519 seed, base64url. A nonce outside NONCE_PATTERN throws: the server
 * would refuse it anyway, and failing here points at the caller's bug.
 */
export function signRequest(input: {
  installationId: string;
  privateKey: string;
  method: string;
  pathWithQuery: string;
  body: Uint8Array | string;
  now?: Date;
  nonce?: string;
}): SignedRequestHeaders {
  const nonce = input.nonce ?? randomBytes(18).toString('base64url');
  if (!NONCE_PATTERN.test(nonce)) throw new TypeError('signRequest: nonce must match [A-Za-z0-9_-]{16,64}');
  const seed = fromBase64Url(input.privateKey);
  if (seed.length !== 32) throw new TypeError('signRequest: privateKey must be a base64url 32-byte Ed25519 seed');
  const timestamp = (input.now ?? new Date()).toISOString();
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
  const signature = sign(
    null,
    Buffer.from(canonicalRequest({ method: input.method, pathWithQuery: input.pathWithQuery, timestamp, nonce, body: input.body }), 'utf8'),
    key,
  );
  return {
    'X-Installation-Id': input.installationId,
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Signature': toBase64Url(signature),
  };
}

/**
 * Checks the signature only. The clock window and nonce replay are the
 * server's job (they need its clock and its nonce table), so a true here is
 * necessary but not sufficient. Never throws: a malformed signature, key or
 * header just means "not valid". Header names are matched case-insensitively
 * because Node lower-cases them on the way in.
 */
export function verifyRequestSignature(input: {
  publicKey: string;
  method: string;
  pathWithQuery: string;
  body: Uint8Array | string;
  headers: Record<string, string | undefined>;
}): boolean {
  try {
    const lower: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(input.headers)) lower[k.toLowerCase()] = v;
    const timestamp = lower[HEADER_TIMESTAMP];
    const nonce = lower[HEADER_NONCE];
    const signature = lower[HEADER_SIGNATURE];
    if (!timestamp || !nonce || !signature) return false;
    if (!TIMESTAMP_PATTERN.test(timestamp) || !NONCE_PATTERN.test(nonce)) return false;

    const keyBytes = fromBase64Url(input.publicKey);
    const sigBytes = fromBase64Url(signature);
    if (keyBytes.length !== 32 || sigBytes.length !== 64) return false;
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(keyBytes)]), format: 'der', type: 'spki' });
    const canonical = canonicalRequest({ method: input.method, pathWithQuery: input.pathWithQuery, timestamp, nonce, body: input.body });
    return verify(null, Buffer.from(canonical, 'utf8'), key, Buffer.from(sigBytes));
  } catch {
    return false;
  }
}
