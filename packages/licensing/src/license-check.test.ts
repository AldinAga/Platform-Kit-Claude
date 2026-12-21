import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  acceptKeySet,
  generateSigningKeyPair,
  signKeySet,
  signLicenseCheck,
  verifySignedLicenseCheck,
  type KeySet,
  type LicenseCheckPayload,
} from './index.js';

const NONCE = 'AbCdEfGhIjKlMnOp0123';
const payload: LicenseCheckPayload = {
  type: 'license_check',
  product: 'hotel',
  client_id: 'c-1',
  installation_id: null,
  nonce: NONCE,
  result: 'active',
  subscription_status: 'active',
  modules: ['pos'],
  limits: { rooms: 10 },
  current_period_end: '2026-12-31T00:00:00.000Z',
  grace_until: '2027-01-07T00:00:00.000Z',
  error_code: null,
  issued_at: '2026-12-21T10:00:00.000Z',
  expires_at: '2026-12-21T10:10:00.000Z',
};
const now = new Date('2026-12-21T10:01:00.000Z');
const expected = { product: 'hotel', clientId: 'c-1', nonce: NONCE };

function setup() {
  const k = generateSigningKeyPair();
  const signer = { keyId: 'k1', privateKeyPem: k.privateKeyPem };
  const keySet: KeySet = {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [{ key_id: 'k1', public_key: k.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }],
  };
  return { signer, keySet };
}

describe('signLicenseCheck', () => {
  it('refuses a payload the hubs would reject', () => {
    const { signer } = setup();
    expect(() => signLicenseCheck({ ...payload, expires_at: '2026-12-21T10:10:01.000Z' }, signer)).toThrow(/10 minutes/);
    expect(() => signLicenseCheck({ ...payload, type: 'license' } as never, signer)).toThrow(/license_check/);
    expect(() => signLicenseCheck({ ...payload, result: 'x' } as never, signer)).toThrow(/result/);
    const suspended = { ...payload, result: 'suspended' as const, subscription_status: null, current_period_end: null, grace_until: null, limits: {} };
    expect(() => signLicenseCheck(suspended, signer)).toThrow(/modules/);
    expect(() => signLicenseCheck({ ...suspended, modules: [] }, signer)).not.toThrow();
    // Unknown result with everything else valid for a non-active answer: only `result` can reject it.
    expect(() => signLicenseCheck({ ...suspended, modules: [], result: 'maybe' } as never, signer)).toThrow(/result/);
    // The envelope shares no object with the caller's payload.
    const env = signLicenseCheck(payload, signer);
    expect(env.payload).not.toBe(payload);
    expect(env.payload.modules).not.toBe(payload.modules);
  });
});

describe('verifySignedLicenseCheck', () => {
  it('accepts what signLicenseCheck produced and returns its payload', () => {
    const { signer, keySet } = setup();
    const signed = signLicenseCheck(payload, signer);
    expect(verifySignedLicenseCheck({ signed, keySet, expected, now })).toEqual({ ok: true, payload });
  });

  it('throws when the caller sent no valid nonce: replay protection is not optional', () => {
    const { signer, keySet } = setup();
    const signed = signLicenseCheck(payload, signer);
    expect(() => verifySignedLicenseCheck({ signed, keySet, expected: { ...expected, nonce: 'short' }, now })).toThrow(TypeError);
  });

  it('rejects hostile shapes without throwing, with the exact reason', () => {
    const { keySet } = setup();
    const reason = (signed: unknown) => verifySignedLicenseCheck({ signed, keySet, expected, now });
    expect(reason(undefined)).toEqual({ ok: false, reason: 'missing_signed' });
    expect(reason(null)).toEqual({ ok: false, reason: 'missing_signed' });
    for (const signed of [7, 'x', [], {}, { format: 1, key_id: 'k1', payload: {}, signature: 's' }, { format: 1, key_id: 'k1', payload, signature: 5 }]) {
      expect(reason(signed)).toEqual({ ok: false, reason: 'bad_format' });
    }
    // A payload that cannot be copied (a function value) is hostile too, not a crash.
    expect(reason({ format: 1, key_id: 'k1', payload: { fn: () => 1 }, signature: 's' })).toEqual({ ok: false, reason: 'bad_format' });
  });

  it('throws on a clock or skew that would switch the time checks off', () => {
    const { signer, keySet } = setup();
    const signed = signLicenseCheck(payload, signer);
    const run = (n: Date, skewMs?: unknown) =>
      verifySignedLicenseCheck({ signed, keySet, expected, now: n, skewMs: skewMs as number });
    expect(() => run(new Date(NaN))).toThrow(/invalid Date/);
    expect(() => run(new Date(undefined as never))).toThrow(TypeError);
    expect(() => run({ getTime: () => now.getTime() } as never)).toThrow(TypeError);
    class Broken extends Date {}
    expect(() => run(new Broken(NaN))).toThrow(/invalid Date/);
    // A subclass cannot feed the check a different time than the real one.
    class Liar extends Date {
      override getTime(): number {
        return NaN;
      }
    }
    expect(run(new Liar(now.getTime())).ok).toBe(true);
    for (const bad of [NaN, Infinity, -1, 1.5, '300000', 300_001, 300_000_000, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => run(now, bad)).toThrow(/skewMs/);
    }
    expect(run(now, 300_000).ok).toBe(true); // the contract's own skew is the largest accepted
    // A Date from another realm is a valid clock.
    expect(run(runInNewContext(`new Date(${now.getTime()})`) as Date).ok).toBe(true);
    // A skewMs of 0 is a legitimate setting.
    expect(run(now, 0).ok).toBe(true);
  });

  it('does not read the input twice: the result is a private copy of what was verified', () => {
    const { signer, keySet } = setup();
    const signed = signLicenseCheck(payload, signer);
    const r = verifySignedLicenseCheck({ signed, keySet, expected, now });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.payload).not.toBe(signed.payload);
    expect(r.payload.modules).not.toBe(signed.payload.modules);
    signed.payload.modules.push('hacked'); // caller mutates its own object afterwards
    expect(r.payload.modules).toEqual(['pos']);
    // Verified bytes are the returned bytes: a payload that changes between reads is not accepted.
    let reads = 0;
    const flapping = { ...signLicenseCheck(payload, signer) } as { payload: unknown };
    const real = flapping.payload;
    Object.defineProperty(flapping, 'payload', { get: () => (reads++ === 0 ? real : { ...(real as object), result: 'none' }) });
    expect(verifySignedLicenseCheck({ signed: flapping, keySet, expected, now }).ok).toBe(true);
    expect(reads).toBe(1);
  });

  it('after a rotation: unknown_key, then accepts once the new key set is taken', () => {
    const old = setup();
    const next = generateSigningKeyPair();
    const set2 = signKeySet(
      {
        type: 'keyset',
        issued_at: '2026-12-01T00:00:00Z',
        keys: [
          { key_id: 'k1', public_key: old.keySet.keys[0]!.public_key, active_from: '2026-01-01T00:00:00Z', active_until: '2026-12-15T00:00:00Z' },
          { key_id: 'k2', public_key: next.publicKey, active_from: '2026-12-01T00:00:00Z', active_until: null },
        ],
      },
      old.signer
    );
    const signed = signLicenseCheck(payload, { keyId: 'k2', privateKeyPem: next.privateKeyPem });
    // The hub still holds the pinned set: it must refetch, not guess.
    expect(verifySignedLicenseCheck({ signed, keySet: old.keySet, expected, now })).toEqual({ ok: false, reason: 'unknown_key' });
    const accepted = acceptKeySet(set2, old.keySet);
    if (!accepted.ok) throw new Error('rotation set was rejected');
    expect(verifySignedLicenseCheck({ signed, keySet: accepted.keySet, expected, now }).ok).toBe(true);
  });
});

describe('single reads (getters cannot show the check one value and the use another)', () => {
  it('signLicenseCheck signs exactly what it validated', () => {
    const { signer, keySet } = setup();
    let reads = 0;
    const suspended = {
      ...payload,
      result: 'suspended',
      subscription_status: null,
      current_period_end: null,
      grace_until: null,
      limits: {},
    } as Record<string, unknown>;
    // First read: valid for a suspended answer. Any later read: modules on a suspended answer.
    Object.defineProperty(suspended, 'modules', { enumerable: true, get: () => (reads++ === 0 ? [] : ['pos']) });
    const env = signLicenseCheck(suspended as never, signer);
    expect(env.payload.modules).toEqual([]);
    expect(reads).toBe(1);
    expect(verifySignedLicenseCheck({ signed: env, keySet, expected, now }).ok).toBe(true);
  });

  it('verifySignedLicenseCheck reads key_id and signature once', () => {
    const { signer, keySet } = setup();
    const real = signLicenseCheck(payload, signer);
    const counts = { key_id: 0, signature: 0 };
    const signed = { format: 1, payload: real.payload } as Record<string, unknown>;
    // Valid on the first read, hostile on any later one.
    Object.defineProperty(signed, 'key_id', { get: () => (counts.key_id++ === 0 ? real.key_id : 7) });
    Object.defineProperty(signed, 'signature', { get: () => (counts.signature++ === 0 ? real.signature : 7) });
    expect(verifySignedLicenseCheck({ signed, keySet, expected, now }).ok).toBe(true);
    expect(counts).toEqual({ key_id: 1, signature: 1 });
  });
});


describe('host-realm structuredClone (Jest node environment)', () => {
  it('does not depend on structuredClone: sign and verify work when it returns foreign-realm objects', () => {
    const original = globalThis.structuredClone;
    // What Jest's node environment effectively does: a clone made in another realm.
    globalThis.structuredClone = ((v: unknown) => runInNewContext(`(${JSON.stringify(v)})`)) as typeof structuredClone;
    try {
      const { signer, keySet } = setup();
      const env = signLicenseCheck(payload, signer);
      expect(Object.getPrototypeOf(env.payload)).toBe(Object.prototype);
      const v = verifySignedLicenseCheck({ signed: env, keySet, expected, now });
      expect(v.ok).toBe(true);
      if (v.ok) expect(Object.getPrototypeOf(v.payload)).toBe(Object.prototype);
    } finally {
      globalThis.structuredClone = original;
    }
  });

  it('accepts a foreign-realm plain payload and rejects non-plain, cyclic and too deep ones', () => {
    const { signer, keySet } = setup();
    const foreign = runInNewContext(`(${JSON.stringify(payload)})`) as LicenseCheckPayload;
    expect(verifySignedLicenseCheck({ signed: signLicenseCheck(foreign, signer), keySet, expected, now }).ok).toBe(true);
    expect(() => signLicenseCheck({ ...payload, extra: new Date() } as never, signer)).toThrow(TypeError);
    const cyc: Record<string, unknown> = { ...payload };
    cyc.self = cyc;
    expect(() => signLicenseCheck(cyc as never, signer)).toThrow(TypeError);
    const env = signLicenseCheck(payload, signer);
    expect(verifySignedLicenseCheck({ signed: { ...env, payload: cyc }, keySet, expected, now })).toEqual({ ok: false, reason: 'bad_format' });
  });
});

describe('copy rules of 0.5.2', () => {
  const parse = (text: string) => JSON.parse(text) as Record<string, unknown>;

  it('keeps __proto__ as an own key, top level and nested: it is signed and its removal or addition breaks the signature', () => {
    const { signer, keySet } = setup();
    for (const p of [
      { ...payload, ...parse('{"__proto__":1}') },
      { ...payload, limits: parse('{"rooms":10,"__proto__":1}') },
    ] as LicenseCheckPayload[]) {
      const env = signLicenseCheck(p, signer);
      const plain = signLicenseCheck(payload, signer);
      expect(env.signature).not.toBe(plain.signature);
      // A message as JSON.parse delivers it (what a 0.5.1 signer hashed, key kept) verifies.
      const wire = JSON.parse(JSON.stringify(env)) as unknown;
      expect(verifySignedLicenseCheck({ signed: wire, keySet, expected, now }).ok).toBe(true);
      // The unsigned variant of the same signature does not.
      expect(verifySignedLicenseCheck({ signed: { ...plain, payload: p }, keySet, expected, now })).toEqual({ ok: false, reason: 'bad_signature' });
    }
    // Added after signing: not silently dropped, so the signature no longer matches.
    const env = signLicenseCheck(payload, signer);
    const tampered = { ...env, payload: { ...env.payload, ...parse('{"__proto__":1}') } };
    expect(verifySignedLicenseCheck({ signed: tampered, keySet, expected, now })).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects depth over 16 and more than 10000 nodes (shared objects counted per reference)', () => {
    const { signer, keySet } = setup();
    let deep: unknown = 1;
    for (let i = 0; i < 20; i++) deep = { a: deep };
    expect(() => signLicenseCheck({ ...payload, deep } as never, signer)).toThrow(/JSON value/);
    const shared = Array.from({ length: 100 }, () => 1);
    const wide = Array.from({ length: 101 }, () => shared); // ~10200 nodes from 101 references
    expect(() => signLicenseCheck({ ...payload, wide } as never, signer)).toThrow(/too many nodes/);
    const env = signLicenseCheck(payload, signer);
    expect(verifySignedLicenseCheck({ signed: { ...env, payload: { ...env.payload, wide } }, keySet, expected, now })).toEqual({ ok: false, reason: 'bad_format' });
  });

  it('reads each payload property once', () => {
    const { signer } = setup();
    let reads = 0;
    const p = { ...payload } as Record<string, unknown>;
    Object.defineProperty(p, 'product', { enumerable: true, get: () => (++reads === 1 ? 'hotel' : 'other') });
    const env = signLicenseCheck(p as never, signer);
    expect(reads).toBe(1);
    expect(env.payload.product).toBe('hotel');
  });

  const nest = (n: number) => {
    let v: unknown = 1;
    for (let i = 0; i < n; i++) v = { a: v };
    return v;
  };
  const count = (v: unknown): number =>
    v !== null && typeof v === 'object' ? 1 + Object.values(v).reduce((n: number, x) => n + count(x), 0) : 1;

  it('depth limit is exact: 16 nested objects pass, 17 fail', () => {
    const { signer } = setup();
    expect(() => signLicenseCheck({ ...payload, d: nest(15) } as never, signer)).not.toThrow();
    expect(() => signLicenseCheck({ ...payload, d: nest(16) } as never, signer)).not.toThrow();
    expect(() => signLicenseCheck({ ...payload, d: nest(17) } as never, signer)).toThrow(/JSON value/);
  });

  it('node limit is exact: 10000 nodes pass, 10001 fail', () => {
    const { signer } = setup();
    const base = count(payload) + 1; // payload plus the array itself
    const withItems = (n: number) => ({ ...payload, list: Array.from({ length: n }, () => 1) }) as never;
    expect(() => signLicenseCheck(withItems(10000 - base), signer)).not.toThrow();
    expect(() => signLicenseCheck(withItems(10001 - base), signer)).toThrow(/too many nodes/);
  });

  it('__proto__ with an object, null or inside an array value stays an own key', () => {
    const { signer, keySet } = setup();
    for (const text of ['{"__proto__":{"a":1}}', '{"__proto__":null}', '{"list":[{"__proto__":1}]}']) {
      const p = { ...payload, ...parse(text) } as never;
      const env = signLicenseCheck(p, signer);
      expect(Object.keys(env.payload)).toEqual(Object.keys(p));
      const wire = JSON.parse(JSON.stringify(env)) as unknown;
      expect(verifySignedLicenseCheck({ signed: wire, keySet, expected, now }).ok).toBe(true);
    }
  });

  it('an undefined property is refused: TypeError when signing, bad_format when verifying', () => {
    const { signer, keySet } = setup();
    expect(() => signLicenseCheck({ ...payload, extra: undefined } as never, signer)).toThrow(TypeError);
    const env = signLicenseCheck(payload, signer);
    expect(verifySignedLicenseCheck({ signed: { ...env, payload: { ...env.payload, extra: undefined } }, keySet, expected, now })).toEqual({ ok: false, reason: 'bad_format' });
  });
});
