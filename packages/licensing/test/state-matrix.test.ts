import { describe, expect, it } from 'vitest';
import {
  createAccessResolver,
  evaluateLicense,
  generateSigningKeyPair,
  EMPTY_MEMORY,
  signLicense,
  type KeySet,
  type SubscriptionStatus,
  type VerifierMemory,
} from '../src/index.js';
// Internal on purpose: a licence with reversed dates is one signLicense refuses to sign, and it still needs a valid
// signature so rule 6 (not rule 3) is what rejects it.
import { signPayload } from '../src/signing.js';

/*
 * State matrix: every combination of
 *   subscription status (trial, active, past_due, suspended, cancelled)
 *   x phase (before valid_until, inside grace, past grace)
 *   x expiry_mode (safe_mode, hard_lock)
 *   x key (current, removed from the set, retiring)
 *   x clock (normal, set back inside the tolerance, set back beyond it with memory)
 * is run through evaluateLicense and through the access resolver (one safe action, one other action).
 *
 * The expected values below are literals written from SPEC sections 6 and 7, never computed from src, so any change
 * of verifier behaviour fails at least one named row. DUPLICATION IS INTENTIONAL: single cells are also pinned in
 * src/evaluate.test.ts, src/resolver.test.ts, src/clock-watermark.test.ts, test/boundaries.test.ts,
 * test/vectors.test.ts (vectors/license-v1.json) and src/contract.ts; this file is the only place that pins the whole
 * cross product, including its interactions (a suspended licence under a removed key is unknown_key, not EXPIRED; a
 * clock set back beyond the tolerance is a rollback for every status).
 */

const TOL_MIN = 10; // default clock tolerance, minutes
const { publicKey, privateKeyPem } = generateSigningKeyPair();
const signer = { keyId: 'k1', privateKeyPem };
const sets: Record<'current' | 'removed' | 'retiring', KeySet> = {
  current: {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [{ key_id: 'k1', public_key: publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }],
  },
  // The key is dropped from the set: the only revocation (SPEC 5).
  removed: { issued_at: '2026-01-01T00:00:00Z', keys: [] },
  // Retired after the licence was issued, before every evaluation below: retirement is not revocation.
  retiring: {
    issued_at: '2026-01-01T00:00:00Z',
    keys: [{ key_id: 'k1', public_key: publicKey, active_from: '2026-01-01T00:00:00Z', active_until: '2026-10-11T00:00:00Z' }],
  },
};

// Licence: issued 10-10 08:00, valid_until 11-09 08:00, grace_until 11-16 08:00 (UTC).
const licence = (status: SubscriptionStatus, mode: 'safe_mode' | 'hard_lock') =>
  signLicense(
    {
      type: 'license', license_id: 'l-1', revision: 1, client_id: 'c-1', product: 'hotel', installation_id: 'i-1',
      subscription_status: status, modules: ['hotel.core'], limits: {},
      issued_at: '2026-10-10T08:00:00Z', valid_until: '2026-11-09T08:00:00Z', grace_until: '2026-11-16T08:00:00Z',
      expiry_mode: mode, claims: {},
    },
    signer
  );

const phases = ['before', 'grace', 'past'] as const;
const phaseNow = { before: '2026-10-20T00:00:00Z', grace: '2026-11-09T08:05:00Z', past: '2026-11-16T08:05:00Z' };
// What a previous evaluation at phaseNow stored: the watermark is capped 1 ms after grace_until.
const watermark = { before: '2026-10-20T00:00:00Z', grace: '2026-11-09T08:05:00Z', past: '2026-11-16T08:00:00.001Z' };
const minutesBefore = (iso: string, min: number) => new Date(Date.parse(iso) - min * 60_000);

type Clock = 'normal' | 'back_within' | 'back_beyond';
function setup(clock: Clock, phase: (typeof phases)[number]): { now: Date; memory: VerifierMemory } {
  const memory: VerifierMemory = {
    highestRevision: clock === 'normal' ? 0 : 1,
    maxIssuedAt: clock === 'normal' ? null : '2026-10-10T08:00:00Z',
    lastServerTime: null,
    highestNow: clock === 'normal' ? null : watermark[phase],
  };
  const back = { normal: 0, back_within: TOL_MIN / 2, back_beyond: TOL_MIN + 1 }[clock];
  // Set back from the stored watermark (what the tolerance is measured from), not from the real time.
  return { now: minutesBefore(clock === 'normal' ? phaseNow[phase] : watermark[phase], back), memory };
}

// EXPECTED[key][clock][status] = outcome per phase [before, grace, past]. 'INVALID/x' is state INVALID with reason x.
const dated = {
  // trial follows the dates like active and past_due (SPEC 6, rule 8 note).
  trial: ['VALID', 'GRACE', 'EXPIRED'],
  active: ['VALID', 'GRACE', 'EXPIRED'],
  past_due: ['VALID', 'GRACE', 'EXPIRED'],
  suspended: ['EXPIRED', 'EXPIRED', 'EXPIRED'],
  cancelled: ['EXPIRED', 'EXPIRED', 'EXPIRED'],
};
const all = (outcome: string) => ({
  trial: [outcome, outcome, outcome], active: [outcome, outcome, outcome], past_due: [outcome, outcome, outcome],
  suspended: [outcome, outcome, outcome], cancelled: [outcome, outcome, outcome],
});
const datedOnly = dated;
const EXPECTED: Record<'current' | 'removed' | 'retiring', Record<Clock, Record<string, string[]>>> = {
  current: { normal: datedOnly, back_within: datedOnly, back_beyond: all('INVALID/clock_rollback') },
  retiring: { normal: datedOnly, back_within: datedOnly, back_beyond: all('INVALID/clock_rollback') },
  // The key check (rule 2) comes before the clock check (rule 7) and the state (rule 8): status and clock do not matter.
  removed: { normal: all('INVALID/unknown_key'), back_within: all('INVALID/unknown_key'), back_beyond: all('INVALID/unknown_key') },
};

// RESOLVED[outcome][mode] = decision for [safe action, other action] (SPEC 7). Every INVALID reason is invalid_license.
const ok = { allowed: true, reason: 'ok' };
const grace = { allowed: true, reason: 'grace' };
const denied = { allowed: false, reason: 'invalid_license' };
const RESOLVED: Record<string, Record<'safe_mode' | 'hard_lock', object[]>> = {
  VALID: { safe_mode: [ok, ok], hard_lock: [ok, ok] },
  GRACE: { safe_mode: [grace, grace], hard_lock: [grace, grace] },
  EXPIRED: {
    safe_mode: [{ allowed: true, reason: 'safe_mode_allowed' }, { allowed: false, reason: 'safe_mode_blocked' }],
    hard_lock: [{ allowed: false, reason: 'expired_hard_lock' }, { allowed: false, reason: 'expired_hard_lock' }],
  },
  INVALID: { safe_mode: [denied, denied], hard_lock: [denied, denied] },
};

const resolve = createAccessResolver({ safeModeAllowed: new Set(['stay.check_out']) });
const SAFE = { module: 'hotel.core', action: 'stay.check_out' };
const OTHER = { module: 'hotel.core', action: 'stay.check_in' };

const rows = (['current', 'removed', 'retiring'] as const).flatMap((key) =>
  (['normal', 'back_within', 'back_beyond'] as const).flatMap((clock) =>
    (['trial', 'active', 'past_due', 'suspended', 'cancelled'] as const).flatMap((status) =>
      phases.flatMap((phase, i) =>
        (['safe_mode', 'hard_lock'] as const).map((mode) => ({
          key, clock, status, phase, mode, expected: EXPECTED[key][clock][status][i],
        }))
      )
    )
  )
);

describe('licence state matrix', () => {
  it('has 270 rows', () => {
    expect(rows).toHaveLength(270);
  });

  it.each(rows)('$key key, clock $clock, $status, $phase, $mode', ({ key, clock, status, phase, mode, expected }) => {
    const { now, memory } = setup(clock, phase);
    const ev = evaluateLicense({ envelope: licence(status, mode), installationId: 'i-1', keySet: sets[key], memory, now });
    expect(ev.state === 'INVALID' ? `INVALID/${ev.reason}` : ev.state).toBe(expected);
    const [safe, other] = RESOLVED[expected.split('/')[0]][mode];
    expect(resolve(ev, SAFE)).toEqual(safe);
    expect(resolve(ev, OTHER)).toEqual(other);
  });
});

/*
 * Rejection reasons that do not depend on the key or the clock above, across every status and both modes. The reason
 * is decided before the status is read (SPEC 6 rules 1, 1b, 5, 6 come before rule 8), so every status gives the same
 * reason and the resolver denies every action with invalid_license (SPEC 7).
 */
const NOW = new Date('2026-10-20T00:00:00Z');
const statuses = ['trial', 'active', 'past_due', 'suspended', 'cancelled'] as const;
const modes = ['safe_mode', 'hard_lock'] as const;
const reversedDates = (status: SubscriptionStatus, mode: 'safe_mode' | 'hard_lock') => {
  const env = licence(status, mode);
  return signPayload({ ...env.payload, grace_until: '2026-11-01T00:00:00Z' }, signer);
};
// Each builder returns the evaluation input for one reason. Expected reasons are literals from SPEC 6.
const reasons: Record<string, (s: SubscriptionStatus, m: 'safe_mode' | 'hard_lock') => Parameters<typeof evaluateLicense>[0]> = {
  // Rule 1: the envelope format is not 1.
  bad_format: (s, m) => ({ envelope: { ...licence(s, m), format: 2 }, installationId: 'i-1', keySet: sets.current, memory: { ...EMPTY_MEMORY }, now: NOW }),
  // Rule 1b: the trusted set ends exactly now (the instant itself is expired).
  expired_keyset: (s, m) => ({ envelope: licence(s, m), installationId: 'i-1', keySet: { ...sets.current, expires_at: '2026-10-20T00:00:00Z' }, memory: { ...EMPTY_MEMORY }, now: NOW }),
  // Rule 5: the licence is revision 1, the verifier has seen revision 2.
  stale_revision: (s, m) => ({ envelope: licence(s, m), installationId: 'i-1', keySet: sets.current, memory: { ...EMPTY_MEMORY, highestRevision: 2 }, now: NOW }),
  // Rule 6: grace_until (11-01) is before valid_until (11-09).
  bad_dates: (s, m) => ({ envelope: reversedDates(s, m), installationId: 'i-1', keySet: sets.current, memory: { ...EMPTY_MEMORY }, now: NOW }),
};
const reasonRows = Object.keys(reasons).flatMap((reason) =>
  statuses.flatMap((status) => modes.map((mode) => ({ reason, status, mode })))
);

describe('licence state matrix: rejection reasons', () => {
  it('has 40 rows', () => {
    expect(reasonRows).toHaveLength(40);
  });

  it.each(reasonRows)('$reason, $status, $mode', ({ reason, status, mode }) => {
    const ev = evaluateLicense(reasons[reason](status, mode));
    expect(ev).toEqual({ state: 'INVALID', reason });
    expect(resolve(ev, SAFE)).toEqual(denied);
    expect(resolve(ev, OTHER)).toEqual(denied);
  });

  // Order of the rules: the earlier rule wins when two apply.
  it('bad_format wins over expired_keyset (rule 1 before 1b)', () => {
    const ev = evaluateLicense({ ...reasons.expired_keyset('active', 'safe_mode'), envelope: { ...licence('active', 'safe_mode'), format: 2 } });
    expect(ev).toEqual({ state: 'INVALID', reason: 'bad_format' });
  });
  it('expired_keyset wins over unknown_key (rule 1b before 2)', () => {
    const ev = evaluateLicense({ ...reasons.expired_keyset('active', 'safe_mode'), keySet: { ...sets.removed, expires_at: '2026-10-20T00:00:00Z' } });
    expect(ev).toEqual({ state: 'INVALID', reason: 'expired_keyset' });
  });
  it('stale_revision wins over bad_dates (rule 5 before 6)', () => {
    const ev = evaluateLicense({ ...reasons.bad_dates('active', 'safe_mode'), memory: { ...EMPTY_MEMORY, highestRevision: 2 } });
    expect(ev).toEqual({ state: 'INVALID', reason: 'stale_revision' });
  });
});
