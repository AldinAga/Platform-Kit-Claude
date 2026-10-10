import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY,
  evaluateLicense,
  type EvaluateInput,
  type VerifierMemory,
} from './evaluate.js';
import type { KeySet } from './keyset.js';
import { generateSigningKeyPair, signLicense } from './signing.js';
import type { LicenseEnvelope, LicensePayload } from './types.js';

const { publicKey, privateKeyPem } = generateSigningKeyPair();

const basePayload: LicensePayload = {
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
  return { keys: [{ key_id: 'sig-1', public_key: publicKey, active_from: from, active_until: until }] };
}

function issue(overrides: Partial<LicensePayload> = {}): LicenseEnvelope {
  return signLicense({ ...basePayload, ...overrides }, { keyId: 'sig-1', privateKeyPem });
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
    ['unknown_key', { keySet: { keys: [] } }],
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
    });
  });
  it('keeps the higher remembered values and leaves lastServerTime alone', () => {
    const memory: VerifierMemory = {
      highestRevision: 9,
      maxIssuedAt: '2026-10-12T00:00:00Z',
      lastServerTime: '2026-10-13T00:00:00Z',
    };
    const r = evaluateLicense(input({ memory, envelope: issue({ revision: 9 }) }));
    expect(r.state !== 'INVALID' && r.memory).toEqual(memory);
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
  it.each([NaN, -1, 1.5, Infinity])('throws TypeError for memory.highestRevision = %s', (n) => {
    expect(() =>
      evaluateLicense(input({ memory: { ...EMPTY_MEMORY, highestRevision: n } }))
    ).toThrow(TypeError);
  });
});
