import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY,
  evaluateLicense,
  type EvaluateInput,
  type VerifierMemory,
} from './evaluate.js';
import type { KeySet } from './keyset.js';
import { generateSigningKeyPair, signPayload } from './signing.js';
import type { LicenseEnvelope, LicensePayload } from './types.js';

const { publicKey, privateKeyPem } = generateSigningKeyPair();

const basePayload: LicensePayload = {
  type: 'license',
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

const at = (s: string) => new Date(s);

function keyActive(from: string, until: string | null): KeySet {
  return {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [{ key_id: 'sig-1', public_key: publicKey, active_from: from, active_until: until }],
  };
}

// Signs without signLicense's validation: these tests feed the verifier licences
// the signer would refuse, and need a valid signature so the rule under test fires.
function issue(overrides: Partial<LicensePayload> = {}): LicenseEnvelope {
  return signPayload({ ...basePayload, ...overrides }, { keyId: 'sig-1', privateKeyPem });
}

function untyped(): unknown {
  const { type: _type, ...rest } = basePayload;
  return signPayload(rest, { keyId: 'sig-1', privateKeyPem });
}

// Changes the payload after signing, so the signature no longer matches.
function tamper(env: LicenseEnvelope, changes: Partial<LicensePayload>): LicenseEnvelope {
  return { ...env, payload: { ...env.payload, ...changes } };
}

function input(overrides: Partial<EvaluateInput> = {}): EvaluateInput {
  return {
    envelope: issue(),
    installationId: 'inst-1',
    keySet: keyActive('2026-01-01T00:00:00Z', null),
    memory: EMPTY_MEMORY,
    now: at('2026-10-15T00:00:00Z'),
    ...overrides,
  };
}

describe('evaluateLicense', () => {
  it('is VALID before valid_until and at exactly valid_until', () => {
    expect(evaluateLicense(input()).state).toBe('VALID');
    expect(evaluateLicense(input({ now: at('2026-11-09T08:00:00Z') })).state).toBe('VALID');
  });
  it('is GRACE after valid_until and at exactly grace_until', () => {
    expect(evaluateLicense(input({ now: at('2026-11-09T08:00:00.001Z') })).state).toBe('GRACE');
    expect(evaluateLicense(input({ now: at('2026-11-16T08:00:00Z') })).state).toBe('GRACE');
  });
  it('is EXPIRED one millisecond after grace_until', () => {
    expect(evaluateLicense(input({ now: at('2026-11-16T08:00:00.001Z') })).state).toBe('EXPIRED');
  });
  it.each(['suspended', 'cancelled'] as const)('treats %s as EXPIRED while dates are valid', (s) => {
    expect(evaluateLicense(input({ envelope: issue({ subscription_status: s }) })).state).toBe(
      'EXPIRED'
    );
  });
  it('keeps past_due VALID', () => {
    expect(
      evaluateLicense(input({ envelope: issue({ subscription_status: 'past_due' }) })).state
    ).toBe('VALID');
  });

  it.each<[string, Partial<EvaluateInput>]>([
    ['bad_format', { envelope: { ...issue(), format: 2 } }],
    ['bad_format', { envelope: 'not an object' }],
    ['bad_format', { envelope: null }],
    ['bad_format', { envelope: { ...issue(), payload: undefined } }],
    ['bad_format', { envelope: { ...issue(), signature: 5 } }],
    ['bad_format', { envelope: tamper(issue(), { revision: '1' as never }) }],
    ['bad_format', { envelope: tamper(issue(), { modules: 'hotel.core' as never }) }],
    ['bad_format', { envelope: issue({ revision: 1.5 }) }],
    ['bad_format', { envelope: issue({ revision: -1 }) }],
    ['bad_format', { envelope: tamper(issue(), { limits: { rooms: 'many' } as never }) }],
    ['bad_format', { envelope: tamper(issue(), { subscription_status: 'weird' as never }) }],
    // I2: correctly signed, so only the discriminator check can reject them.
    ['bad_format', { envelope: issue({ type: 'keyset' as never }) }],
    ['bad_format', { envelope: untyped() }],
    // R12: a revision past 2^53 cannot be compared exactly in every language.
    ['bad_format', { envelope: issue({ revision: 2 ** 53 }) }],
    // M3: limits are counts; a negative, fractional or inexact one is a publisher bug.
    ['bad_format', { envelope: issue({ limits: { rooms: -1 } }) }],
    ['bad_format', { envelope: issue({ limits: { rooms: 1.5 } }) }],
    ['bad_format', { envelope: issue({ limits: { rooms: 2 ** 53 } }) }],
    ['unknown_key', { keySet: { issued_at: '2026-01-01T00:00:00Z', keys: [] } }],
    ['unknown_key', { keySet: keyActive('2026-10-11T00:00:00Z', null) }], // not yet active at issued_at
    ['unknown_key', { keySet: keyActive('2026-01-01T00:00:00Z', '2026-10-09T00:00:00Z') }], // retired before issued_at
    ['unknown_key', { envelope: issue({ issued_at: 'sutra' }) }],
    ['unknown_key', { envelope: issue({ issued_at: '2026-10-10T08:00:00' }) }], // R2: zone-less
    ['bad_signature', { envelope: tamper(issue(), { modules: ['hotel.core', 'hotel.channels'] }) }],
    ['wrong_installation', { installationId: 'inst-2' }],
    [
      'stale_revision',
      { envelope: issue({ revision: 4 }), memory: { ...EMPTY_MEMORY, highestRevision: 5 } },
    ],
    ['bad_dates', { envelope: issue({ valid_until: 'sutra' }) }],
    ['bad_dates', { envelope: issue({ grace_until: 'sutra' }) }],
    ['bad_dates', { envelope: issue({ valid_until: '2026-13-45T00:00:00Z' }) }], // matches the shape, not a date
    ['bad_dates', { envelope: issue({ grace_until: '2026-11-01T00:00:00Z' }) }],
    ['bad_dates', { envelope: issue({ valid_until: '2026-11-09T08:00:00' }) }], // R2: zone-less
    ['bad_dates', { envelope: issue({ grace_until: '2026-11-16T08:00:00' }) }], // R2: zone-less
    ['bad_dates', { envelope: issue({ valid_until: '2026-02-30T00:00:00Z' }) }], // not a real day
    ['bad_dates', { envelope: issue({ grace_until: '2026-11-09T24:00:00Z' }) }], // Date.parse rolls 24:00 over
    ['unknown_key', { envelope: issue({ issued_at: '2026-02-30T00:00:00Z' }) }],
    ['clock_rollback', { now: at('2026-10-10T07:49:59Z') }], // 10 min + 1 s before issued_at
    [
      'clock_rollback',
      {
        memory: { ...EMPTY_MEMORY, lastServerTime: '2026-10-20T00:00:00Z' },
        now: at('2026-10-15T00:00:00Z'),
      },
    ],
    [
      'clock_rollback',
      {
        memory: { ...EMPTY_MEMORY, maxIssuedAt: '2026-10-20T00:00:00Z' },
        now: at('2026-10-15T00:00:00Z'),
      },
    ],
  ])('returns INVALID/%s', (reason, overrides) => {
    expect(evaluateLicense(input(overrides))).toEqual({ state: 'INVALID', reason });
  });

  // R12: retirement does not revoke, so a licence signed by a retired (or leaked)
  // key must not be able to run for years; the span bounds what such a key can mint.
  describe('maximum licence span', () => {
    const NINETY_DAYS_MS = 7_776_000_000;
    const span = (grace_until: string) =>
      issue({ valid_until: '2027-01-01T08:00:00Z', grace_until });

    it('accepts grace_until exactly 90 days after issued_at by default', () => {
      expect(evaluateLicense(input({ envelope: span('2027-01-08T08:00:00Z') })).state).toBe(
        'VALID'
      );
    });
    it('rejects grace_until one millisecond beyond 90 days as bad_dates', () => {
      expect(evaluateLicense(input({ envelope: span('2027-01-08T08:00:00.001Z') }))).toEqual({
        state: 'INVALID',
        reason: 'bad_dates',
      });
    });
    it('honours a larger maxLicenseSpanMs', () => {
      const envelope = span('2027-01-08T08:00:00.001Z');
      expect(
        evaluateLicense(input({ envelope, maxLicenseSpanMs: NINETY_DAYS_MS + 1 })).state
      ).toBe('VALID');
    });
    it('honours a smaller maxLicenseSpanMs', () => {
      // The base licence spans 37 days (issued 10-10, grace until 11-16).
      expect(evaluateLicense(input({ maxLicenseSpanMs: 36 * 86_400_000 }))).toEqual({
        state: 'INVALID',
        reason: 'bad_dates',
      });
    });
    it.each([-1, 1.5, NaN, Infinity])('throws TypeError for maxLicenseSpanMs = %s', (n) => {
      expect(() => evaluateLicense(input({ maxLicenseSpanMs: n }))).toThrow(TypeError);
    });
  });

  // M1: a caller mutating the shared default would change every later evaluation
  // that starts from it.
  it('freezes EMPTY_MEMORY', () => {
    expect(Object.isFrozen(EMPTY_MEMORY)).toBe(true);
  });

  it('tolerates a clock up to 10 minutes behind issued_at', () => {
    expect(evaluateLicense(input({ now: at('2026-10-10T07:50:00Z') })).state).toBe('VALID');
  });
  it('honours a custom clockToleranceMs', () => {
    const now = at('2026-10-10T07:59:00Z');
    expect(evaluateLicense(input({ now, clockToleranceMs: 0 }))).toEqual({
      state: 'INVALID',
      reason: 'clock_rollback',
    });
  });
  it('accepts unknown payload fields and unknown module keys', () => {
    expect(
      evaluateLicense(
        input({
          envelope: issue({ modules: ['hotel.core', 'future.module'], extra_field: 1 } as never),
        })
      ).state
    ).toBe('VALID');
  });
  it('advances memory to the highest revision and issued_at seen', () => {
    const r = evaluateLicense(input({ envelope: issue({ revision: 7 }) }));
    expect(r.state !== 'INVALID' && r.memory).toEqual({
      highestRevision: 7,
      maxIssuedAt: '2026-10-10T08:00:00Z',
      lastServerTime: null,
      highestNow: expect.any(String),
    });
  });
  it('keeps the higher remembered values and leaves lastServerTime alone', () => {
    const memory: VerifierMemory = {
      highestRevision: 9,
      maxIssuedAt: '2026-10-12T00:00:00Z',
      lastServerTime: '2026-10-13T00:00:00Z',
    };
    const r = evaluateLicense(input({ memory, envelope: issue({ revision: 9 }) }));
    expect(r.state !== 'INVALID' && r.memory).toEqual({ ...memory, highestNow: expect.any(String) });
  });

  it.each<[string, VerifierMemory]>([
    ['maxIssuedAt', { ...EMPTY_MEMORY, maxIssuedAt: '2026-10-10T08:00:00' }],
    ['lastServerTime', { ...EMPTY_MEMORY, lastServerTime: 'yesterday' }],
    ['maxIssuedAt', { ...EMPTY_MEMORY, maxIssuedAt: '2026-02-30T00:00:00Z' }],
  ])('throws TypeError for a malformed memory.%s', (_name, memory) => {
    expect(() => evaluateLicense(input({ memory }))).toThrow(TypeError);
  });

  // A NaN highestRevision would make every `revision < highest` comparison false,
  // silently switching the rollback guard off; a negative one weakens it.
  it.each([NaN, -1, 1.5, Infinity, 2 ** 53])('throws TypeError for memory.highestRevision = %s', (n) => {
    expect(() =>
      evaluateLicense(input({ memory: { ...EMPTY_MEMORY, highestRevision: n } }))
    ).toThrow(TypeError);
  });
});
