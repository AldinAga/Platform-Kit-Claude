import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY,
  acceptTrustedTime,
  evaluateLicense,
  generateSigningKeyPair,
  licenseExpiryNotice,
  type KeySet,
  type LicensePayload,
  type VerifierMemory,
} from '../src/index.js';
import { signPayload } from '../src/signing.js';

// Boundary matrix for licence evaluation. Each case pins one edge (the instant itself and one millisecond either side)
// that no other test file pins. Edges already pinned elsewhere: valid_until and grace_until exact and +1 ms
// (src/evaluate.test.ts), 90-day span exact and +1 ms, default tolerance edge with and without a watermark
// (vectors/license-v1.json), expiring_soon at 7 days and grace_ending_soon at 24 h (test/expiry-notice.test.ts).

const TOL = 600_000;
const k = generateSigningKeyPair();
const keySet: KeySet = {
  issued_at: '2026-01-01T00:00:00Z',
  keys: [{ key_id: 'k1', public_key: k.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }],
};
const ISSUED = '2026-10-10T08:00:00Z';
const VALID_UNTIL = '2026-11-09T08:00:00Z';
const GRACE_UNTIL = '2026-11-16T08:00:00Z';
const ms = (iso: string) => Date.parse(iso);
const iso = (n: number) => new Date(n).toISOString();

const base: LicensePayload = {
  type: 'license',
  license_id: 'lic-1',
  revision: 1,
  client_id: 'c-1',
  product: 'hotel',
  installation_id: 'inst-1',
  subscription_status: 'active',
  modules: ['core'],
  limits: {},
  issued_at: ISSUED,
  valid_until: VALID_UNTIL,
  grace_until: GRACE_UNTIL,
  expiry_mode: 'safe_mode',
  claims: {},
};

function run(
  nowMs: number,
  memory: VerifierMemory = EMPTY_MEMORY,
  overrides: Partial<LicensePayload> = {},
  clockToleranceMs?: number
) {
  return evaluateLicense({
    envelope: signPayload({ ...base, ...overrides }, { keyId: 'k1', privateKeyPem: k.privateKeyPem }),
    installationId: 'inst-1',
    keySet,
    memory,
    now: new Date(nowMs),
    ...(clockToleranceMs === undefined ? {} : { clockToleranceMs }),
  });
}
const outcome = (r: ReturnType<typeof run>) => (r.state === 'INVALID' ? `INVALID/${r.reason}` : r.state);

describe('boundaries: subscription status inside the date phases', () => {
  it.each(['suspended', 'cancelled'] as const)('%s is EXPIRED in the grace phase and after it, to the millisecond', (s) => {
    expect(outcome(run(ms(VALID_UNTIL) + 1, EMPTY_MEMORY, { subscription_status: s }))).toBe('EXPIRED');
    expect(outcome(run(ms(GRACE_UNTIL), EMPTY_MEMORY, { subscription_status: s }))).toBe('EXPIRED');
    expect(outcome(run(ms(GRACE_UNTIL) + 1, EMPTY_MEMORY, { subscription_status: s }))).toBe('EXPIRED');
  });
  it('past_due follows the dates: VALID at valid_until, GRACE one ms later, GRACE at grace_until, EXPIRED one ms later', () => {
    const o = (t: number) => outcome(run(t, EMPTY_MEMORY, { subscription_status: 'past_due' }));
    expect([o(ms(VALID_UNTIL)), o(ms(VALID_UNTIL) + 1), o(ms(GRACE_UNTIL)), o(ms(GRACE_UNTIL) + 1)]).toEqual([
      'VALID',
      'GRACE',
      'GRACE',
      'EXPIRED',
    ]);
  });
});

describe('boundaries: valid_until and grace_until relative to each other', () => {
  it('grace_until equal to valid_until is accepted: VALID at the instant, EXPIRED one ms later (no grace)', () => {
    const o = { grace_until: VALID_UNTIL };
    expect(outcome(run(ms(VALID_UNTIL), EMPTY_MEMORY, o))).toBe('VALID');
    expect(outcome(run(ms(VALID_UNTIL) + 1, EMPTY_MEMORY, o))).toBe('EXPIRED');
  });
  it('grace_until one ms before valid_until is bad_dates', () => {
    expect(outcome(run(ms(ISSUED), EMPTY_MEMORY, { grace_until: '2026-11-09T07:59:59.999Z' }))).toBe('INVALID/bad_dates');
  });
});

describe('boundaries: clock tolerance edge is inclusive', () => {
  it('custom tolerance: exactly N ms behind issued_at passes, N + 1 is clock_rollback', () => {
    expect(outcome(run(ms(ISSUED) - 1000, EMPTY_MEMORY, {}, 1000))).toBe('VALID');
    expect(outcome(run(ms(ISSUED) - 1001, EMPTY_MEMORY, {}, 1000))).toBe('INVALID/clock_rollback');
  });
  it('tolerance 0: issued_at itself passes, one ms earlier is clock_rollback', () => {
    expect(outcome(run(ms(ISSUED), EMPTY_MEMORY, {}, 0))).toBe('VALID');
    expect(outcome(run(ms(ISSUED) - 1, EMPTY_MEMORY, {}, 0))).toBe('INVALID/clock_rollback');
  });
  it.each(['maxIssuedAt', 'lastServerTime'] as const)('the same inclusive edge holds against memory.%s', (field) => {
    const ref = '2026-10-20T00:00:00.000Z';
    const memory: VerifierMemory = { ...EMPTY_MEMORY, [field]: ref };
    expect(outcome(run(ms(ref) - TOL, memory))).toBe('VALID');
    expect(outcome(run(ms(ref) - TOL - 1, memory))).toBe('INVALID/clock_rollback');
  });
});

describe('boundaries: watermark (highestNow)', () => {
  it('stepping back from a stored watermark by exactly the tolerance passes, by one ms more is clock_rollback', () => {
    const t0 = ms('2026-10-15T12:00:00.000Z');
    const first = run(t0);
    if (first.state === 'INVALID') throw new Error('unexpected');
    expect(first.memory.highestNow).toBe(iso(t0));
    expect(outcome(run(t0 - TOL, first.memory))).toBe('VALID');
    expect(outcome(run(t0 - TOL - 1, first.memory))).toBe('INVALID/clock_rollback');
  });
  it('a licence issued at the same instant as maxIssuedAt is not fresh: the watermark still applies', () => {
    const memory: VerifierMemory = { highestRevision: 1, maxIssuedAt: ISSUED, lastServerTime: null, highestNow: '2026-10-15T12:00:00.000Z' };
    expect(outcome(run(ms('2026-10-15T11:49:59.999Z'), memory))).toBe('INVALID/clock_rollback');
  });
  it('a licence issued one ms after maxIssuedAt is fresh: the watermark is dropped and restarts from the clock', () => {
    const memory: VerifierMemory = { highestRevision: 1, maxIssuedAt: '2026-10-10T07:59:59.999Z', lastServerTime: null, highestNow: '2026-10-15T12:00:00.000Z' };
    const now = ms('2026-10-12T00:00:00.000Z');
    const r = run(now, memory);
    expect(outcome(r)).toBe('VALID');
    expect(r.state !== 'INVALID' && r.memory.highestNow).toBe(iso(now));
  });
  it('a watermark at valid_until keeps VALID, one ms past it makes a clock set back inside the tolerance read GRACE', () => {
    const mem = (highestNow: string): VerifierMemory => ({ highestRevision: 1, maxIssuedAt: ISSUED, lastServerTime: null, highestNow });
    const back = ms(VALID_UNTIL) - 5 * 60_000;
    expect(outcome(run(back, mem('2026-11-09T08:00:00.000Z')))).toBe('VALID');
    expect(outcome(run(back, mem('2026-11-09T08:00:00.001Z')))).toBe('GRACE');
  });
  it('the cap is grace_until + 1 ms: exactly grace_until is GRACE and stores itself, one ms later is EXPIRED and stores the cap', () => {
    const atGrace = run(ms(GRACE_UNTIL));
    const pastGrace = run(ms(GRACE_UNTIL) + 1);
    const farAhead = run(ms(GRACE_UNTIL) + 86_400_000);
    expect([atGrace.state, atGrace.state !== 'INVALID' && atGrace.memory.highestNow]).toEqual(['GRACE', '2026-11-16T08:00:00.000Z']);
    expect([pastGrace.state, pastGrace.state !== 'INVALID' && pastGrace.memory.highestNow]).toEqual(['EXPIRED', '2026-11-16T08:00:00.001Z']);
    expect([farAhead.state, farAhead.state !== 'INVALID' && farAhead.memory.highestNow]).toEqual(['EXPIRED', '2026-11-16T08:00:00.001Z']);
  });
  it('once the cap is stored, the tolerance edge is measured from the cap, and the state stays EXPIRED', () => {
    const capped = run(ms(GRACE_UNTIL) + 1);
    if (capped.state === 'INVALID') throw new Error('unexpected');
    const cap = ms(GRACE_UNTIL) + 1;
    expect(outcome(run(cap - TOL, capped.memory))).toBe('EXPIRED');
    expect(outcome(run(cap - TOL - 1, capped.memory))).toBe('INVALID/clock_rollback');
  });
});

describe('boundaries: acceptTrustedTime', () => {
  const mark = '2026-03-25T00:00:00.000Z';
  const mem: VerifierMemory = { ...EMPTY_MEMORY, highestNow: mark };
  it('a trusted time equal to the watermark or one ms above it changes nothing, one ms below lowers it', () => {
    expect(acceptTrustedTime(mem, mark)).toBe(mem);
    expect(acceptTrustedTime(mem, '2026-03-25T00:00:00.001Z')).toBe(mem);
    expect(acceptTrustedTime(mem, '2026-03-24T23:59:59.999Z').highestNow).toBe('2026-03-24T23:59:59.999Z');
  });
});

describe('boundaries: licenseExpiryNotice', () => {
  const DAY = 86_400_000;
  const p = { valid_until: '2026-01-31T00:00:00.000Z', grace_until: '2026-02-07T00:00:00.000Z', subscription_status: 'active' as const };
  const validMs = ms(p.valid_until);
  const graceMs = ms(p.grace_until);
  const code = (t: number, o = {}, status: LicensePayload['subscription_status'] = 'active') =>
    licenseExpiryNotice({ ...p, subscription_status: status }, new Date(t), o).code;

  it('a custom expiringSoonMs is inclusive: exactly N ms out is expiring_soon, N + 1 is ok', () => {
    expect(code(validMs - 1000, { expiringSoonMs: 1000 })).toBe('expiring_soon');
    expect(code(validMs - 1001, { expiringSoonMs: 1000 })).toBe('ok');
  });
  it('a custom graceEndingSoonMs is inclusive: exactly N ms out is grace_ending_soon, N + 1 is in_grace', () => {
    expect(code(graceMs - 1000, { graceEndingSoonMs: 1000 })).toBe('grace_ending_soon');
    expect(code(graceMs - 1001, { graceEndingSoonMs: 1000 })).toBe('in_grace');
  });
  it('thresholds of 0 apply only at the instant itself', () => {
    const zero = { expiringSoonMs: 0, graceEndingSoonMs: 0 };
    expect(code(validMs, zero)).toBe('expiring_soon');
    expect(code(validMs - 1, zero)).toBe('ok');
    expect(code(graceMs, zero)).toBe('grace_ending_soon');
    expect(code(graceMs - 1, zero)).toBe('in_grace');
  });
  it('grace_ending_soon starts exactly 24 h before grace_until and msRemaining counts to grace_until', () => {
    expect(licenseExpiryNotice(p, new Date(graceMs - DAY))).toEqual({ code: 'grace_ending_soon', msRemaining: DAY, thresholdMs: DAY });
    expect(licenseExpiryNotice(p, new Date(graceMs - DAY - 1))).toEqual({ code: 'in_grace', msRemaining: DAY + 1, thresholdMs: DAY });
  });
  it.each(['suspended', 'cancelled'] as const)('%s is expired in the grace phase and at both instants', (s) => {
    for (const t of [validMs, validMs + 1, graceMs - DAY, graceMs, graceMs + 1]) {
      expect(licenseExpiryNotice({ ...p, subscription_status: s }, new Date(t))).toEqual({ code: 'expired', msRemaining: 0, thresholdMs: 0 });
    }
  });
  it('past_due follows the dates, like evaluateLicense', () => {
    expect([code(validMs, {}, 'past_due'), code(validMs + 1, {}, 'past_due'), code(graceMs + 1, {}, 'past_due')]).toEqual([
      'expiring_soon',
      'in_grace',
      'expired',
    ]);
  });
});
