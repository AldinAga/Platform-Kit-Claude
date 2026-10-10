import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { fromBase64Url, toBase64Url } from './base64url.js';
import { canonicalize } from './canonicalize.js';
import { parseUtc } from './timestamp.js';
import type { LicenseEnvelope, LicensePayload, Signer } from './types.js';
import { licensePayloadProblem } from './validate.js';

export function generateSigningKeyPair(): { publicKey: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  // The JWK "x" member is already base64url of the raw 32 public-key bytes,
  // which is the wire format products pin.
  const x = publicKey.export({ format: 'jwk' }).x;
  if (!x) throw new Error('generateSigningKeyPair: public key export has no x');
  return {
    publicKey: x,
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

// node:crypto's sign(null, ...) picks the algorithm from the key, so an RSA or EC
// PEM would silently produce a signature no verifier of this format can check.
function ed25519PrivateKey(privateKeyPem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey(privateKeyPem);
  } catch {
    throw new TypeError('privateKeyPem is not a readable PKCS#8 PEM private key');
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new TypeError(`privateKeyPem is a ${key.asymmetricKeyType} key, not Ed25519`);
  }
  return key;
}

/**
 * The public key (raw 32 bytes, base64url) that pairs with an Ed25519 private key,
 * so the Admin Panel can publish the entry for a key it holds without storing the
 * public half separately.
 */
export function derivePublicKey(privateKeyPem: string): string {
  const x = createPublicKey(ed25519PrivateKey(privateKeyPem)).export({ format: 'jwk' }).x;
  if (!x) throw new TypeError('derivePublicKey: public key export has no x');
  return x;
}

/**
 * Internal: signs any value as-is. Not exported from the package because it skips
 * the type discriminator and the issue-time validation; signLicense and signKeySet
 * are the public entry points.
 */
export function signPayload<T>(
  payload: T,
  signer: Signer
): { format: 1; key_id: string; payload: T; signature: string } {
  if (typeof signer.keyId !== 'string') throw new TypeError('signer.keyId is not a string');
  const key = ed25519PrivateKey(signer.privateKeyPem);
  const signature = sign(null, Buffer.from(canonicalize(payload), 'utf8'), key);
  return {
    format: 1,
    key_id: signer.keyId,
    payload,
    signature: toBase64Url(signature),
  };
}

/**
 * Never throws: a malformed key, signature or payload means "not valid" to the
 * caller, not a crash.
 */
export function verifyPayloadSignature(
  payload: unknown,
  signature: string,
  publicKey: string
): boolean {
  try {
    // Node's JWK import accepts padding and non-zero trailing bits; hold the key to the
    // same canonical encoding as signatures (SPEC 4.3) and the raw 32-byte length.
    if (fromBase64Url(publicKey).length !== 32) return false;
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: publicKey },
      format: 'jwk',
    });
    return verify(
      null,
      Buffer.from(canonicalize(payload), 'utf8'),
      key,
      Buffer.from(fromBase64Url(signature))
    );
  } catch {
    return false;
  }
}

/**
 * Signs a licence after checking it against the rules every verifier applies
 * (SPEC 6 rules 1, 2's timestamp and 6's ordering), throwing TypeError otherwise. A
 * licence the fleet would reject must fail here, at issue time, not lock an
 * installation. The span limit (rule 6) is not checked: it is a per-product verifier
 * setting the signer cannot know.
 */
export function signLicense(payload: LicensePayload, signer: Signer): LicenseEnvelope {
  const problem = licensePayloadProblem(payload);
  if (problem) throw new TypeError(`signLicense: ${problem}`);
  const issued = parseUtc(payload.issued_at);
  const valid = parseUtc(payload.valid_until);
  const grace = parseUtc(payload.grace_until);
  if (Number.isNaN(issued)) throw new TypeError('signLicense: issued_at is not a UTC timestamp');
  if (Number.isNaN(valid)) throw new TypeError('signLicense: valid_until is not a UTC timestamp');
  if (Number.isNaN(grace)) throw new TypeError('signLicense: grace_until is not a UTC timestamp');
  if (grace < valid) throw new TypeError('signLicense: grace_until is before valid_until');
  return signPayload(payload, signer);
}
