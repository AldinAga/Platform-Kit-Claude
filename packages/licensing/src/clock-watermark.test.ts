import { describe, expect, it } from 'vitest';
import { EMPTY_MEMORY, evaluateLicense, generateSigningKeyPair, signLicense, type KeySet, type VerifierMemory } from './index.js';

const k = generateSigningKeyPair();
const signer = { keyId: 'k1', privateKeyPem: k.privateKeyPem };
const keySet: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [{ key_id: 'k1', public_key: k.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }] };
const lic = signLicense({
  type: 'license', license_id: 'l-1', revision: 1, client_id: 'c-1', product: 'hotel', installation_id: 'i-1', subscription_status: 'active',
  modules: ['core'], limits: {}, issued_at: '2026-03-01T00:00:00Z', valid_until: '2026-03-31T00:00:00Z', grace_until: '2026-04-07T00:00:00Z',
  expiry_mode: 'hard_lock', claims: {},
}, signer);
const run = (now: string, memory: VerifierMemory) => evaluateLicense({ envelope: lic, installationId: 'i-1', keySet, memory, now: new Date(now) });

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
});
