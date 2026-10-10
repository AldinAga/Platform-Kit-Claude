import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { fromBase64Url, toBase64Url } from './base64url.js';
import { canonicalize } from './canonicalize.js';
import type { LicenseEnvelope, LicensePayload, Signer } from './types.js';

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

export function signPayload<T>(
  payload: T,
  signer: Signer
): { format: 1; key_id: string; payload: T; signature: string } {
  const signature = sign(null, Buffer.from(canonicalize(payload), 'utf8'), signer.privateKeyPem);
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

export function signLicense(payload: LicensePayload, signer: Signer): LicenseEnvelope {
  return signPayload(payload, signer);
}
