import { createHash, createPrivateKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  MAX_CLOCK_SKEW_MS,
  NONCE_RETENTION_MS,
  canonicalRequest,
  generateSigningKeyPair,
  signRequest,
  verifyRequestSignature,
} from './index.js';

// The raw 32-byte seed of a PKCS#8 Ed25519 key, base64url: the form products
// keep their installation key in.
const seedOf = (pem: string): string => createPrivateKey(pem).export({ format: 'jwk' }).d as string;

const input = (over: Record<string, unknown> = {}) => ({
  method: 'POST',
  pathWithQuery: '/v1/heartbeat?a=1',
  timestamp: '2026-10-10T10:00:00.000Z',
  nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
  body: Buffer.from('{"version":"1.2.3"}'),
  ...over,
});

describe('nonce retention', () => {
  // A request is valid from timestamp-skew to timestamp+skew, so it can be
  // replayed for 2 * skew; a nonce pruned earlier would let that replay through.
  it('outlives the whole replay span of a captured request', () => {
    expect(NONCE_RETENTION_MS).toBeGreaterThan(2 * MAX_CLOCK_SKEW_MS);
  });
});

describe('canonicalRequest', () => {
  it('is METHOD, path+query, timestamp, nonce and body hash joined by newlines', () => {
    const hash = createHash('sha256').update('{"version":"1.2.3"}').digest('hex');
    expect(canonicalRequest(input())).toBe(
      `POST\n/v1/heartbeat?a=1\n2026-10-10T10:00:00.000Z\nAAAAAAAAAAAAAAAAAAAAAA\n${hash}`,
    );
  });

  it('hashes an empty body as the SHA-256 of the empty string', () => {
    expect(canonicalRequest(input({ body: new Uint8Array(0) })).split('\n')[4]).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(canonicalRequest(input({ body: '' })).split('\n')[4]).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('treats a string body as its UTF-8 bytes', () => {
    expect(canonicalRequest(input({ body: 'č' }))).toBe(canonicalRequest(input({ body: Buffer.from('č', 'utf8') })));
  });

  it('upper-cases the method', () => {
    expect(canonicalRequest(input({ method: 'post' }))).toBe(canonicalRequest(input()));
  });
});

describe('signRequest / verifyRequestSignature', () => {
  const keys = generateSigningKeyPair();
  const seed = seedOf(keys.privateKeyPem);
  const sign = (over: Record<string, unknown> = {}) =>
    signRequest({
      installationId: 'inst-1',
      privateKey: seed,
      method: 'POST',
      pathWithQuery: '/v1/heartbeat?a=1',
      body: '{"version":"1.2.3"}',
      ...over,
    });
  const verify = (headers: Record<string, string>, over: Record<string, unknown> = {}) =>
    verifyRequestSignature({
      publicKey: keys.publicKey,
      method: 'POST',
      pathWithQuery: '/v1/heartbeat?a=1',
      body: '{"version":"1.2.3"}',
      headers,
      ...over,
    });

  it('returns the four headers, with a UTC timestamp, a valid nonce and a 64-byte signature', () => {
    const now = new Date('2026-10-10T10:00:00.000Z');
    const h = sign({ now });
    expect(Object.keys(h).sort()).toEqual(['X-Installation-Id', 'X-Nonce', 'X-Signature', 'X-Timestamp']);
    expect(h['X-Installation-Id']).toBe('inst-1');
    expect(h['X-Timestamp']).toBe('2026-10-10T10:00:00.000Z');
    expect(h['X-Nonce']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(h['X-Signature']).toMatch(/^[A-Za-z0-9_-]{86}$/);
  });

  it('generates a fresh nonce per call', () => {
    expect(sign()['X-Nonce']).not.toBe(sign()['X-Nonce']);
  });

  it('round trips', () => {
    expect(verify(sign())).toBe(true);
  });

  it('verifies when the headers arrive lower-cased, as Node delivers them', () => {
    const h = sign();
    const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
    expect(verify(lower)).toBe(true);
  });

  it('signs an empty body for a request without one', () => {
    expect(verify(sign({ method: 'GET', body: '' }), { method: 'GET', body: new Uint8Array(0) })).toBe(true);
  });

  it('a one-byte change in the body breaks the signature', () => {
    expect(verify(sign(), { body: '{"version":"1.2.4"}' })).toBe(false);
  });

  it('a one-byte change in the path breaks the signature', () => {
    expect(verify(sign(), { pathWithQuery: '/v1/heartbeat?a=2' })).toBe(false);
  });

  it('a changed method breaks the signature', () => {
    expect(verify(sign(), { method: 'GET' })).toBe(false);
  });

  it('a changed timestamp or nonce breaks the signature', () => {
    const h = sign();
    expect(verify({ ...h, 'X-Timestamp': '2026-10-10T10:00:01.000Z' })).toBe(false);
    expect(verify({ ...h, 'X-Nonce': 'BBBBBBBBBBBBBBBBBBBBBB' })).toBe(false);
  });

  it("another installation's key fails verification", () => {
    const other = seedOf(generateSigningKeyPair().privateKeyPem);
    expect(verify(sign({ privateKey: other }))).toBe(false);
  });

  it.each([
    ['empty signature', ''],
    ['not base64url', '!!!'],
    ['short signature', 'AAAA'],
  ])('a malformed signature (%s) is false, not a throw', (_l, sig) => {
    expect(verify({ ...sign(), 'X-Signature': sig })).toBe(false);
  });

  it('a missing signature header is false', () => {
    const { 'X-Signature': _drop, ...rest } = sign();
    expect(verify(rest)).toBe(false);
  });

  it('a malformed public key is false, not a throw', () => {
    expect(verify(sign(), { publicKey: 'AAAA' })).toBe(false);
  });

  it.each([
    ['too short', 'abc'],
    ['too long', 'A'.repeat(65)],
    ['forbidden character', 'AAAAAAAAAAAAAAAA+/=='],
  ])('refuses to sign with a bad nonce (%s)', (_l, nonce) => {
    expect(() => sign({ nonce })).toThrow();
  });

  it('refuses a private key that is not a 32-byte seed', () => {
    expect(() => sign({ privateKey: 'AAAA' })).toThrow();
  });
});
