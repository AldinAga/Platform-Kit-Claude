import { describe, expect, it } from 'vitest';
import { fromBase64Url } from './base64url.js';
import { generateSigningKeyPair, signLicense, verifyPayloadSignature } from './signing.js';
import type { LicensePayload } from './types.js';

const payload: LicensePayload = {
  license_id: 'lic-1',
  revision: 1,
  client_id: 'c-1',
  product: 'hotel',
  installation_id: 'inst-1',
  subscription_status: 'active',
  modules: ['hotel.core'],
  limits: { rooms: 40, users: null },
  issued_at: '2026-10-10T08:00:00Z',
  valid_until: '2026-11-09T08:00:00Z',
  grace_until: '2026-11-16T08:00:00Z',
  expiry_mode: 'safe_mode',
  claims: { property_name: 'Vila Lipa — Tara' },
};

describe('signing', () => {
  it('signs and verifies a license', () => {
    const { publicKey, privateKeyPem } = generateSigningKeyPair();
    const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem });
    expect(env.format).toBe(1);
    expect(env.key_id).toBe('sig-1');
    expect(verifyPayloadSignature(env.payload, env.signature, publicKey)).toBe(true);
  });
  it('public key is 32 raw bytes in base64url', () => {
    expect(fromBase64Url(generateSigningKeyPair().publicKey)).toHaveLength(32);
  });
  it('rejects a payload changed after signing', () => {
    const { publicKey, privateKeyPem } = generateSigningKeyPair();
    const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem });
    const tampered = { ...env.payload, modules: [...env.payload.modules, 'hotel.channels'] };
    expect(verifyPayloadSignature(tampered, env.signature, publicKey)).toBe(false);
  });
  it('rejects a signature from a different key', () => {
    const a = generateSigningKeyPair();
    const b = generateSigningKeyPair();
    const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem: a.privateKeyPem });
    expect(verifyPayloadSignature(env.payload, env.signature, b.publicKey)).toBe(false);
  });
  it('is independent of key order in the payload object', () => {
    const { publicKey, privateKeyPem } = generateSigningKeyPair();
    const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem });
    const reordered = Object.fromEntries(Object.entries(env.payload).reverse());
    expect(verifyPayloadSignature(reordered, env.signature, publicKey)).toBe(true);
  });
  it('returns false (does not throw) for a malformed signature or key', () => {
    expect(verifyPayloadSignature(payload, '!!', generateSigningKeyPair().publicKey)).toBe(false);
    expect(verifyPayloadSignature(payload, 'AAAA', 'short')).toBe(false);
  });
  // SPEC 4.3 holds public keys to canonical base64url too; Node's JWK import is lenient.
  it('rejects a public key that is not canonical base64url', () => {
    const { publicKey, privateKeyPem } = generateSigningKeyPair();
    const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem });
    expect(verifyPayloadSignature(env.payload, env.signature, publicKey + '=')).toBe(false);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(publicKey[publicKey.length - 1]!);
    const twin = publicKey.slice(0, -1) + alphabet[last + 1];
    expect(verifyPayloadSignature(env.payload, env.signature, twin)).toBe(false);
  });
});
