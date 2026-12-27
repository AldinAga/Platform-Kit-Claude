import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY,
  WATERMARK_STEP_MS,
  acceptKeySet,
  acceptTrustedTime,
  evaluateLicense,
  generateSigningKeyPair,
  signKeySet,
  type KeySet,
  type LicensePayload,
  type VerifierMemory,
} from '../src/index.js';
import { keySetExpired } from '../src/keyset.js';
import { signPayload } from '../src/signing.js';

// Gaps only: a clock set back across repeated evaluations with the memory kept, the same with no memory, the clock
// against the key set's expires_at, and which verdict wins when a set is expired AND something else is wrong.
// Already pinned elsewhere and not repeated: tolerance and watermark edges, the cap at grace_until + 1 ms
// (test/boundaries.test.ts), the three-licence clock sessions and acceptTrustedTime basics (src/clock-watermark.test.ts),
// expires_at exclusive at second resolution for acceptKeySet / evaluateLicense / verifySignedLicenseCheck and
// chain walking (src/keyset-expiry.test.ts).

const TOL = 600_000;
const MIN = 60_000;
const k = generateSigningKeyPair();
const k2 = generateSigningKeyPair();
const key = { key_id: 'k1', public_key: k.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null };
const signer = { keyId: 'k1', privateKeyPem: k.privateKeyPem };
const root: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [key] };
const ms = (s: string) => Date.parse(s);
const iso = (n: number) => new Date(n).toISOString();

const ISSUED = '2026-10-10T08:00:00Z';
const VALID_UNTIL = '2026-11-09T08:00:00Z';
const GRACE_UNTIL = '2026-11-16T08:00:00Z';
const base: LicensePayload = {
  type: 'license', license_id: 'lic-1', revision: 1, client_id: 'c-1', product: 'hotel', installation_id: 'inst-1',
  subscription_status: 'active', modules: ['core'], limits: {}, issued_at: ISSUED, valid_until: VALID_UNTIL,
  grace_until: GRACE_UNTIL, expiry_mode: 'safe_mode', claims: {},
};
const envelope = signPayload(base, signer);

function run(nowMs: number, memory: VerifierMemory = EMPTY_MEMORY, keySet: KeySet = root, env: unknown = envelope) {
  return evaluateLicense({ envelope: env, installationId: 'inst-1', keySet, memory, now: new Date(nowMs) });
}
const outcome = (r: ReturnType<typeof run>) => (r.state === 'INVALID' ? `INVALID/${r.reason}` : r.state);

// The caller persists the memory of every non-INVALID evaluation and nothing else, like a product that is offline.
function session(times: number[], keySet: KeySet = root, env: unknown = envelope) {
  let memory: VerifierMemory = { ...EMPTY_MEMORY };
  const outcomes: string[] = [];
  const marks: Array<string | null | undefined> = [];
  for (const t of times) {
    const r = run(t, memory, keySet, env);
    outcomes.push(outcome(r));
    if (r.state !== 'INVALID') memory = r.memory;
    marks.push(memory.highestNow);
  }
  return { outcomes, marks, memory };
}

const T0 = ms('2026-10-20T00:00:00Z');
const VU = ms(VALID_UNTIL);
const GU = ms(GRACE_UNTIL);

describe('clock set back, memory kept: repeated evaluations', () => {
  it('stepping back 5 min at a time cannot ratchet the clock down: the reference stays the watermark', () => {
    const s = session([T0, T0 - 5 * MIN, T0 - 10 * MIN, T0 - 15 * MIN, T0 - 20 * MIN]);
    expect(s.outcomes).toEqual(['VALID', 'VALID', 'VALID', 'INVALID/clock_rollback', 'INVALID/clock_rollback']);
    // accepted set-backs leave the watermark where the first reading put it; rejected ones store nothing
    expect(s.marks).toEqual(Array(5).fill(iso(T0)));
  });

  it('a hundred evaluations at a clock 9 min behind the watermark stay VALID and leave the stored memory identical', () => {
    const first = run(T0);
    if (first.state === 'INVALID') throw new Error('unexpected');
    let memory = first.memory;
    for (let i = 0; i < 100; i++) {
      const r = run(T0 - 9 * MIN, memory);
      if (r.state === 'INVALID') throw new Error('unexpected');
      expect(r.state).toBe('VALID');
      expect(r.memory).toStrictEqual(first.memory);
      memory = r.memory;
    }
  });

  it('a rejected set-back stores nothing: the caller keeps the last good memory and recovers when the clock is right', () => {
    const s = session([T0, T0 - 30 * MIN, T0 + 5 * MIN]);
    expect(s.outcomes).toEqual(['VALID', 'INVALID/clock_rollback', 'VALID']);
  });

  it('the clock back by one hour is a rollback, and so is back by one day, at any depth into the valid period', () => {
    for (const back of [60 * MIN, 86_400_000, 20 * 86_400_000]) {
      expect(session([T0, T0 - back]).outcomes).toEqual(['VALID', 'INVALID/clock_rollback']);
    }
  });

  it('with the watermark written every 2 h, the state never improves in any order of clock readings across both boundaries', () => {
    const rank = { VALID: 0, GRACE: 1, EXPIRED: 2 } as const;
    const grid: number[] = [];
    for (let t = VU - 2 * 3_600_000; t <= GU + 2 * 3_600_000; t += 2 * 3_600_000) grid.push(t);
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 30; round++) {
      let memory: VerifierMemory = { ...EMPTY_MEMORY };
      let worst = 0;
      for (let i = 0; i < 40; i++) {
        const r = run(grid[Math.floor(rnd() * grid.length)]!, memory);
        if (r.state === 'INVALID') {
          expect(r.reason).toBe('clock_rollback');
          continue;
        }
        memory = r.memory;
        expect(rank[r.state]).toBeGreaterThanOrEqual(worst);
        worst = rank[r.state];
      }
    }
  });

  it('PINNED LIMIT: inside one write step (under WATERMARK_STEP_MS) a set-back across valid_until does return GRACE to VALID', () => {
    // The watermark is written at most once per step, so it lags the clock; a reading 50 min past valid_until is not
    // stored, and a later reading 25 min before it is still within the tolerance of the stored one. Bounded by the step.
    const s = session([VU - 30 * MIN, VU + 20 * MIN, VU - 25 * MIN]);
    expect(s.outcomes).toEqual(['VALID', 'GRACE', 'VALID']);
    expect(20 * MIN + 30 * MIN).toBeLessThan(WATERMARK_STEP_MS);
    // one more minute of progress (a full step) is written, and then the same set-back is refused
    expect(session([VU - 30 * MIN, VU + 30 * MIN, VU - 25 * MIN]).outcomes).toEqual(['VALID', 'GRACE', 'INVALID/clock_rollback']);
  });

  it('PINNED LIMIT: a forward jump under one step is not stored, so setting back to just under the first reading passes', () => {
    const s = session([T0, T0 + 30 * MIN, T0 - 9 * MIN]);
    expect(s.outcomes).toEqual(['VALID', 'VALID', 'VALID']);
    expect(s.marks[1]).toBe(iso(T0)); // +30 min was not written
    // a jump of two hours is written, and the same set-back is then a rollback
    const big = session([T0, T0 + 120 * MIN, T0 + 120 * MIN - 11 * MIN]);
    expect(big.outcomes).toEqual(['VALID', 'VALID', 'INVALID/clock_rollback']);
    expect(big.marks[1]).toBe(iso(T0 + 120 * MIN));
  });

  it('forward then back: a clock 3 days ahead locks the licence until it is put right, a smaller one inside the tolerance does not', () => {
    const s = session([T0, T0 + 3 * 86_400_000, T0 + 3 * 86_400_000 - 9 * MIN, T0 + 3 * 86_400_000 - 11 * MIN, T0 + 3 * 86_400_000 + MIN]);
    expect(s.outcomes).toEqual(['VALID', 'VALID', 'VALID', 'INVALID/clock_rollback', 'VALID']);
  });
});

describe('clock set back, no usable memory: documented verdicts', () => {
  const afterGrace = GU + 86_400_000;
  const inValid = T0;

  it('PINNED LIMIT: with no memory at all an expired licence reads VALID again when the clock is set back (memory loss or reset)', () => {
    expect(outcome(run(afterGrace))).toBe('EXPIRED');
    expect(outcome(run(inValid, EMPTY_MEMORY))).toBe('VALID');
  });

  it('with no memory, a clock more than the tolerance before the licence issued_at is still clock_rollback', () => {
    expect(outcome(run(ms(ISSUED) - TOL))).toBe('VALID');
    expect(outcome(run(ms(ISSUED) - TOL - 1))).toBe('INVALID/clock_rollback');
  });

  it('memory without highestNow (older version) but with lastServerTime after expiry still blocks the set-back', () => {
    const memory: VerifierMemory = { highestRevision: 1, maxIssuedAt: ISSUED, lastServerTime: iso(afterGrace) };
    expect(outcome(run(inValid, memory))).toBe('INVALID/clock_rollback');
    expect(outcome(run(afterGrace - TOL, memory))).toBe('EXPIRED');
    expect(outcome(run(afterGrace - TOL - 1, memory))).toBe('INVALID/clock_rollback');
  });

  it('memory with only maxIssuedAt and no watermark: the set-back is judged against issued_at alone', () => {
    const memory: VerifierMemory = { highestRevision: 1, maxIssuedAt: ISSUED, lastServerTime: null };
    expect(outcome(run(inValid, memory))).toBe('VALID');
  });
});

describe('acceptTrustedTime, then evaluate', () => {
  const stored = (() => {
    const r = run(T0 + 3 * 86_400_000);
    if (r.state === 'INVALID') throw new Error('unexpected');
    return r.memory;
  })();

  it('lowers only highestNow, keeps every other field, and does not mutate its input', () => {
    const before = JSON.stringify(stored);
    const lowered = acceptTrustedTime(stored, iso(T0 + 86_400_000));
    expect(lowered).toStrictEqual({ ...stored, highestNow: iso(T0 + 86_400_000) });
    expect(JSON.stringify(stored)).toBe(before);
  });

  it('the tolerance is then measured from the proven time: 9 min before it passes, 11 min before is clock_rollback', () => {
    const lowered = acceptTrustedTime(stored, iso(T0 + 86_400_000));
    expect(outcome(run(T0 + 86_400_000 - 9 * MIN, lowered))).toBe('VALID');
    expect(outcome(run(T0 + 86_400_000 - 11 * MIN, lowered))).toBe('INVALID/clock_rollback');
    expect(outcome(run(T0 + 86_400_000 - 11 * MIN, stored))).toBe('INVALID/clock_rollback');
  });

  it('a proven time inside grace lowers a capped watermark: the only way EXPIRED goes back to GRACE', () => {
    const capped = run(GU + 5 * 86_400_000);
    if (capped.state === 'INVALID') throw new Error('unexpected');
    expect(capped.memory.highestNow).toBe(iso(GU + 1));
    const proven = iso(GU - 3_600_000);
    expect(outcome(run(GU - 3_600_000, capped.memory))).toBe('INVALID/clock_rollback');
    expect(outcome(run(GU - 3_600_000, acceptTrustedTime(capped.memory, proven)))).toBe('GRACE');
  });
});

describe('expired key set: boundary at millisecond resolution', () => {
  const E = ms('2026-12-01T00:00:00.500Z');
  const trusted = (expires_at?: string): KeySet => ({ ...root, ...(expires_at === undefined ? {} : { expires_at }) });
  const set = (issued_at: string, expires_at?: string) =>
    signKeySet({ type: 'keyset', issued_at, keys: [key], ...(expires_at === undefined ? {} : { expires_at }) }, signer);

  it('evaluateLicense: the trusted set is usable at expires_at - 1 ms and refused at expires_at and at + 1 ms', () => {
    const ks = trusted('2026-12-01T00:00:00.500Z');
    expect(outcome(run(E - 1, EMPTY_MEMORY, ks))).toBe('EXPIRED'); // the licence itself is long past its grace, the set is fine
    expect(outcome(run(E, EMPTY_MEMORY, ks))).toBe('INVALID/expired_keyset');
    expect(outcome(run(E + 1, EMPTY_MEMORY, ks))).toBe('INVALID/expired_keyset');
  });

  it('keySetExpired: exclusive at the millisecond, never for a set without expires_at', () => {
    const ks = trusted('2026-12-01T00:00:00.500Z');
    expect([keySetExpired(ks, E - 1), keySetExpired(ks, E), keySetExpired(ks, E + 1)]).toEqual([false, true, true]);
    expect(keySetExpired(trusted(), 8.64e15)).toBe(false);
    expect(keySetExpired({ ...root, expires_at: undefined } as KeySet, 8.64e15)).toBe(false);
  });

  it('acceptKeySet: a successor expiring at the clock instant is refused, one ms earlier on the clock is accepted', () => {
    const s = set('2026-11-01T00:00:00Z', '2026-12-01T00:00:00.500Z');
    expect(acceptKeySet(s, root, new Date(E - 1)).ok).toBe(true);
    expect(acceptKeySet(s, root, new Date(E))).toEqual({ ok: false, reason: 'expired_keyset' });
    expect(acceptKeySet(s, root, new Date(E + 1))).toEqual({ ok: false, reason: 'expired_keyset' });
  });

  it('a set without expires_at never expires: the licence reads its date state in 2099, not INVALID', () => {
    expect(outcome(run(ms('2099-01-01T00:00:00Z'), EMPTY_MEMORY, trusted()))).toBe('EXPIRED');
    expect(acceptKeySet(set('2026-02-01T00:00:00Z'), root, new Date('2099-01-01T00:00:00Z')).ok).toBe(true);
  });

  it('a set that expires after the licence ends: expiry of the set still wins from then on', () => {
    const ks = trusted('2026-12-01T00:00:00Z');
    expect(outcome(run(GU + 1, EMPTY_MEMORY, ks))).toBe('EXPIRED');
    expect(outcome(run(ms('2026-12-01T00:00:00Z'), EMPTY_MEMORY, ks))).toBe('INVALID/expired_keyset');
  });

  it('an expired trusted set accepts its successor, and the licence validates under the successor (end to end)', () => {
    const expiredRoot = trusted('2026-11-20T00:00:00Z');
    const now = ms('2026-12-05T00:00:00Z');
    expect(outcome(run(now, EMPTY_MEMORY, expiredRoot))).toBe('INVALID/expired_keyset');
    const r = acceptKeySet(set('2026-12-01T00:00:00Z', '2027-06-01T00:00:00Z'), expiredRoot, new Date(now));
    if (!r.ok) throw new Error('unexpected');
    expect(outcome(run(now, EMPTY_MEMORY, r.keySet))).toBe('EXPIRED');
  });
});

describe('expired key set: which verdict wins', () => {
  const E = ms('2026-12-01T00:00:00Z');
  const expiredRoot: KeySet = { ...root, expires_at: '2026-12-01T00:00:00Z' };
  const now = E + 1;
  const other = { key_id: 'k2', public_key: k2.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null };

  it('acceptKeySet: unknown_key and bad_format come before expired_keyset', () => {
    const byUnknown = signKeySet({ type: 'keyset', issued_at: '2026-11-01T00:00:00Z', keys: [other], expires_at: '2026-11-15T00:00:00Z' }, { keyId: 'k2', privateKeyPem: k2.privateKeyPem });
    expect(acceptKeySet(byUnknown, root, new Date(now))).toEqual({ ok: false, reason: 'unknown_key' });
    const noSignature = { ...byUnknown, signature: 5 };
    expect(acceptKeySet(noSignature, root, new Date(now))).toEqual({ ok: false, reason: 'bad_format' });
    expect(acceptKeySet('x', root, new Date(now))).toEqual({ ok: false, reason: 'bad_format' });
  });

  it('acceptKeySet: an authentic but expired set is expired_keyset, and the same set without a clock is accepted', () => {
    const s = signKeySet({ type: 'keyset', issued_at: '2026-11-01T00:00:00Z', keys: [key], expires_at: '2026-11-15T00:00:00Z' }, signer);
    expect(acceptKeySet(s, root, new Date(now))).toEqual({ ok: false, reason: 'expired_keyset' });
    expect(acceptKeySet(s, root).ok).toBe(true);
  });

  it('evaluateLicense: an expired trusted set wins over every check after the envelope shape', () => {
    const tampered = { ...envelope, payload: { ...envelope.payload, modules: ['core', 'extra'] } };
    const wrongKeyId = { ...envelope, key_id: 'nope' };
    const badDates = signPayload({ ...base, valid_until: GRACE_UNTIL, grace_until: VALID_UNTIL }, signer);
    const wrongInstall = signPayload({ ...base, installation_id: 'other' }, signer);
    const stale = { ...EMPTY_MEMORY, highestRevision: 5 };
    const ahead = { ...EMPTY_MEMORY, maxIssuedAt: ISSUED, highestNow: iso(now + 86_400_000) };
    for (const [env, memory] of [
      [tampered, EMPTY_MEMORY],
      [wrongKeyId, EMPTY_MEMORY],
      [badDates, EMPTY_MEMORY],
      [wrongInstall, EMPTY_MEMORY],
      [envelope, stale],
      [envelope, ahead],
    ] as const) {
      expect(outcome(run(now, memory, expiredRoot, env))).toBe('INVALID/expired_keyset');
    }
    // the same envelopes under a current set show each real reason, so the table above proves precedence
    const fresh: KeySet = { ...root, expires_at: '2027-06-01T00:00:00Z' };
    expect(outcome(run(now, EMPTY_MEMORY, fresh, tampered))).toBe('INVALID/bad_signature');
    expect(outcome(run(now, EMPTY_MEMORY, fresh, wrongKeyId))).toBe('INVALID/unknown_key');
    expect(outcome(run(now, EMPTY_MEMORY, fresh, badDates))).toBe('INVALID/bad_dates');
    expect(outcome(run(now, EMPTY_MEMORY, fresh, wrongInstall))).toBe('INVALID/wrong_installation');
    expect(outcome(run(now, stale, fresh))).toBe('INVALID/stale_revision');
    expect(outcome(run(now, ahead, fresh))).toBe('INVALID/clock_rollback');
  });

  it('evaluateLicense: a malformed envelope is bad_format even under an expired set (shape is checked first)', () => {
    expect(outcome(run(now, EMPTY_MEMORY, expiredRoot, { format: 2 }))).toBe('INVALID/bad_format');
    expect(outcome(run(now, EMPTY_MEMORY, expiredRoot, null))).toBe('INVALID/bad_format');
  });

  it('an expired-set verdict carries no memory, so it cannot be persisted by accident', () => {
    const r = run(now, EMPTY_MEMORY, expiredRoot);
    expect('memory' in r).toBe(false);
  });
});

describe('expired key set against a clock set back', () => {
  const E = ms('2026-12-01T00:00:00Z');
  const expiredRoot: KeySet = { ...root, expires_at: '2026-12-01T00:00:00Z' };
  // This licence is still VALID when the set ends, so the watermark is the clock reading and not the grace cap.
  const live = signPayload({ ...base, issued_at: '2026-11-20T00:00:00Z', valid_until: '2026-12-20T00:00:00Z', grace_until: '2026-12-27T00:00:00Z' }, signer);

  it('PINNED LIMIT: an INVALID/expired_keyset evaluation records nothing, so setting the clock back before expires_at reads the licence again', () => {
    // Memory kept throughout. The set's end is checked against the raw clock only; the watermark is written by
    // evaluations that get as far as the state, which the expired verdict does not.
    const s = session([E - 5 * MIN, E + 86_400_000, E - 6 * MIN], expiredRoot, live);
    expect(s.outcomes).toEqual(['VALID', 'INVALID/expired_keyset', 'VALID']);
    expect(s.marks[1]).toBe(iso(E - 5 * MIN)); // the day past the end left no trace
  });

  it('beyond the tolerance of the last stored watermark the set-back is still a rollback, even though the set has expired in between', () => {
    const s = session([E - 5 * MIN, E + 86_400_000, E - 16 * MIN], expiredRoot, live);
    expect(s.outcomes).toEqual(['VALID', 'INVALID/expired_keyset', 'INVALID/clock_rollback']);
  });

  it('with no memory the set-back reads the licence again (nothing remembers that the set expired)', () => {
    expect(outcome(run(E + 1, EMPTY_MEMORY, expiredRoot, live))).toBe('INVALID/expired_keyset');
    expect(outcome(run(E - 1, EMPTY_MEMORY, expiredRoot, live))).toBe('VALID');
  });
});
