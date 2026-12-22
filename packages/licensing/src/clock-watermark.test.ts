import { describe, expect, it } from 'vitest';
import { EMPTY_MEMORY, WATERMARK_STEP_MS, acceptTrustedTime, evaluateLicense, generateSigningKeyPair, signLicense, type KeySet, type VerifierMemory } from './index.js';

const k = generateSigningKeyPair();
const signer = { keyId: 'k1', privateKeyPem: k.privateKeyPem };
const keySet: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [{ key_id: 'k1', public_key: k.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }] };
const mk = (revision: number, issued_at: string, valid_until: string, grace_until: string) => signLicense({
  type: 'license', license_id: 'l-1', revision, client_id: 'c-1', product: 'hotel', installation_id: 'i-1', subscription_status: 'active',
  modules: ['core'], limits: {}, issued_at, valid_until, grace_until,
  expiry_mode: 'hard_lock', claims: {},
}, signer);
const lic = mk(1, '2026-03-01T00:00:00Z', '2026-03-31T00:00:00Z', '2026-04-07T00:00:00Z');
const renewed = mk(2, '2026-03-20T12:00:00Z', '2026-04-19T12:00:00Z', '2026-04-26T12:00:00Z');
const run = (now: string, memory: VerifierMemory, envelope: unknown = lic) => evaluateLicense({ envelope, installationId: 'i-1', keySet, memory, now: new Date(now) });

// The caller persists the memory handed back after every evaluation and nothing else (no server contact: offline).
function session(steps: string[]) {
  let memory: VerifierMemory = { ...EMPTY_MEMORY };
  return steps.map((now) => {
    const r = run(now, memory);
    if (r.state !== 'INVALID') memory = r.memory;
    return r.state === 'INVALID' ? r.reason : r.state;
  });
}

describe('local clock watermark: setting the clock back never revives or extends a licence', () => {
  it('an expired licence stays dead after the clock goes back into the valid period', () => {
    expect(session(['2026-03-20T00:00:00Z', '2026-04-10T00:00:00Z', '2026-03-25T00:00:00Z'])).toEqual(['VALID', 'EXPIRED', 'clock_rollback']);
  });
  it('grace does not come back after expiry either', () => {
    expect(session(['2026-04-01T00:00:00Z', '2026-04-10T00:00:00Z', '2026-04-02T00:00:00Z'])).toEqual(['GRACE', 'EXPIRED', 'clock_rollback']);
  });
  it('going back by less than the tolerance (10 min) is still allowed', () => {
    expect(session(['2026-03-20T00:00:00Z', '2026-03-19T23:55:00Z'])).toEqual(['VALID', 'VALID']);
  });
  it('a forward jump far past grace_until is capped there, so it cannot lock the licence beyond its own end', () => {
    expect(session(['2030-01-01T00:00:00Z', '2026-04-08T00:00:00Z'])).toEqual(['EXPIRED', 'EXPIRED']);
  });
  it('memory stored by an older version (no highestNow) keeps working', () => {
    const r = run('2026-03-20T00:00:00Z', { highestRevision: 1, maxIssuedAt: null, lastServerTime: null });
    expect(r.state).toBe('VALID');
  });
  it('a corrupt highestNow fails loudly like the other memory timestamps', () => {
    expect(() => run('2026-03-20T00:00:00Z', { ...EMPTY_MEMORY, highestNow: 'garbage' })).toThrow(TypeError);
  });

  it('the last ten minutes before the cap are not repeatable GRACE: expired stays expired', () => {
    expect(session(['2026-04-10T00:00:00Z', '2026-04-06T23:55:00Z', '2026-04-06T23:55:00Z', '2026-04-06T23:50:30Z'])).toEqual(['EXPIRED', 'EXPIRED', 'EXPIRED', 'EXPIRED']);
  });
  it('a clock set far ahead and put right locks until a newer signed licence arrives, which recovers', () => {
    let memory: VerifierMemory = { ...EMPTY_MEMORY };
    const step = (now: string, envelope: unknown = lic) => {
      const r = run(now, memory, envelope);
      if (r.state !== 'INVALID') memory = r.memory;
      return r.state === 'INVALID' ? r.reason : r.state;
    };
    expect(step('2026-03-10T00:00:00Z')).toBe('VALID');
    expect(step('2026-03-25T00:00:00Z')).toBe('VALID'); // wrong clock, far ahead
    expect(step('2026-03-20T12:30:00Z')).toBe('clock_rollback'); // put right: blocked
    expect(step('2026-03-20T12:30:00Z', renewed)).toBe('VALID'); // renewed licence, issued_at 03-20T12:00: recovered
    expect(step('2026-03-20T12:31:00Z', renewed)).toBe('VALID');
  });
  it('acceptTrustedTime lowers the watermark to a proven time, and only lowers it', () => {
    const high = { ...EMPTY_MEMORY, highestNow: '2026-03-25T00:00:00.000Z' };
    expect(acceptTrustedTime(high, '2026-03-20T12:30:00Z').highestNow).toBe('2026-03-20T12:30:00Z');
    expect(acceptTrustedTime(high, '2026-03-26T00:00:00Z')).toBe(high);
    expect(acceptTrustedTime(EMPTY_MEMORY, '2026-03-26T00:00:00Z')).toBe(EMPTY_MEMORY);
    expect(() => acceptTrustedTime(high, 'garbage')).toThrow(TypeError);
    const after = run('2026-03-20T12:30:00Z', acceptTrustedTime(high, '2026-03-20T12:30:00Z'));
    expect(after.state).toBe('VALID');
  });
  it('the watermark never falls across any order of clock readings', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 20; round++) {
      let memory: VerifierMemory = { ...EMPTY_MEMORY };
      let last = -Infinity;
      for (let i = 0; i < 40; i++) {
        const now = new Date(Date.parse('2026-03-01T00:00:00Z') + rnd() * 45 * 86_400_000).toISOString();
        const r = run(now, memory);
        if (r.state === 'INVALID') continue;
        memory = r.memory;
        const mark = Date.parse(memory.highestNow as string);
        expect(mark).toBeGreaterThanOrEqual(last);
        last = mark;
      }
    }
  });
  it('writes the watermark at most once per hour of clock progress (store writes), and at the cap', () => {
    let memory: VerifierMemory = { ...EMPTY_MEMORY };
    let writes = 0;
    for (let m = 0; m <= 180; m++) {
      const r = run(new Date(Date.parse('2026-03-10T00:00:00Z') + m * 60_000).toISOString(), memory);
      if (r.state === 'INVALID') throw new Error('unexpected');
      if (JSON.stringify(r.memory) !== JSON.stringify(memory)) writes++;
      memory = r.memory;
    }
    expect(writes).toBe(4); // first reading, then +60, +120, +180 minutes
    expect(WATERMARK_STEP_MS).toBe(3_600_000);
  });
  it('a correction of the clock by less than the step plus tolerance, after steady running, does not lock', () => {
    let memory: VerifierMemory = { ...EMPTY_MEMORY };
    for (let m = 0; m <= 119; m++) {
      const r = run(new Date(Date.parse('2026-03-10T00:00:00Z') + m * 60_000).toISOString(), memory);
      if (r.state !== 'INVALID') memory = r.memory;
    }
    expect(run('2026-03-10T01:05:00Z', memory).state).toBe('VALID'); // 54 min back from 01:59; watermark is 01:00
  });
  it('reaching the cap is written even when less than a step has passed, so expiry cannot be undone', () => {
    expect(session(['2026-04-06T23:45:00Z', '2026-04-07T00:00:01Z', '2026-04-06T23:55:00Z'])).toEqual(['GRACE', 'EXPIRED', 'EXPIRED']);
  });
  it('acceptTrustedTime refuses a time older than the newest licence seen (maxIssuedAt)', () => {
    const mem = { ...EMPTY_MEMORY, maxIssuedAt: '2026-03-20T00:00:00Z', highestNow: '2026-03-25T00:00:00.000Z' };
    expect(acceptTrustedTime(mem, '2026-03-19T00:00:00Z')).toBe(mem);
    expect(acceptTrustedTime(mem, '2026-03-20T00:00:00Z').highestNow).toBe('2026-03-20T00:00:00Z'); // equal is real time
    expect(() => acceptTrustedTime({ ...mem, maxIssuedAt: 'garbage' }, '2026-03-21T00:00:00Z')).toThrow(TypeError);
  });
});
