import { describe, expect, it } from 'vitest';
import { licenseExpiryNotice, evaluateLicense, EMPTY_MEMORY } from '../src/index.js';
import { buildVectors } from '../scripts/generate-vectors.js';

const DAY = 86_400_000;
const p = { valid_until: '2026-01-31T00:00:00.000Z', grace_until: '2026-02-07T00:00:00.000Z', subscription_status: 'active' as const };
const at = (iso: string) => new Date(iso);

describe('licenseExpiryNotice', () => {
  it('ok well before valid_until', () => {
    expect(licenseExpiryNotice(p, at('2026-01-10T00:00:00.000Z'))).toEqual({ code: 'ok', msRemaining: 21 * DAY, thresholdMs: 7 * DAY });
  });
  it('expiring_soon exactly 7 days out, ok 1 ms earlier', () => {
    expect(licenseExpiryNotice(p, at('2026-01-24T00:00:00.000Z')).code).toBe('expiring_soon');
    expect(licenseExpiryNotice(p, at('2026-01-23T23:59:59.999Z')).code).toBe('ok');
  });
  it('valid_until instant is still valid, 1 ms later is in_grace', () => {
    expect(licenseExpiryNotice(p, at('2026-01-31T00:00:00.000Z'))).toMatchObject({ code: 'expiring_soon', msRemaining: 0 });
    expect(licenseExpiryNotice(p, at('2026-01-31T00:00:00.001Z')).code).toBe('in_grace');
  });
  it('grace_ending_soon inside the last 24 h, in_grace before', () => {
    expect(licenseExpiryNotice(p, at('2026-02-06T00:00:00.000Z')).code).toBe('grace_ending_soon');
    expect(licenseExpiryNotice(p, at('2026-02-05T23:59:59.999Z')).code).toBe('in_grace');
  });
  it('grace reports msRemaining to grace_until and the grace threshold', () => {
    expect(licenseExpiryNotice(p, at('2026-02-03T00:00:00.000Z'))).toEqual({ code: 'in_grace', msRemaining: 4 * DAY, thresholdMs: DAY });
    expect(licenseExpiryNotice(p, at('2026-02-06T12:00:00.000Z'), { graceEndingSoonMs: 2 * DAY })).toEqual({
      code: 'grace_ending_soon',
      msRemaining: DAY / 2,
      thresholdMs: 2 * DAY,
    });
    expect(licenseExpiryNotice(p, at('2026-02-07T00:00:00.000Z'))).toEqual({ code: 'grace_ending_soon', msRemaining: 0, thresholdMs: DAY });
  });
  it('grace_until instant is still grace, 1 ms later is expired', () => {
    expect(licenseExpiryNotice(p, at('2026-02-07T00:00:00.000Z')).code).toBe('grace_ending_soon');
    expect(licenseExpiryNotice(p, at('2026-02-07T00:00:00.001Z'))).toEqual({ code: 'expired', msRemaining: 0, thresholdMs: 0 });
  });
  it('suspended and cancelled are expired whatever the dates', () => {
    for (const s of ['suspended', 'cancelled'] as const) {
      expect(licenseExpiryNotice({ ...p, subscription_status: s }, at('2026-01-01T00:00:00.000Z')).code).toBe('expired');
    }
  });
  it('caller thresholds apply', () => {
    expect(licenseExpiryNotice(p, at('2026-01-10T00:00:00.000Z'), { expiringSoonMs: 30 * DAY }).code).toBe('expiring_soon');
    expect(licenseExpiryNotice(p, at('2026-02-01T00:00:00.000Z'), { graceEndingSoonMs: 10 * DAY }).code).toBe('grace_ending_soon');
    expect(licenseExpiryNotice(p, at('2026-01-30T00:00:00.000Z'), { expiringSoonMs: 0 }).code).toBe('ok');
  });
  it('throws on caller errors', () => {
    expect(() => licenseExpiryNotice(p, new Date(NaN))).toThrow(TypeError);
    expect(() => licenseExpiryNotice(p, at('2026-01-01T00:00:00.000Z'), { expiringSoonMs: -1 })).toThrow(TypeError);
    expect(() => licenseExpiryNotice(p, at('2026-01-01T00:00:00.000Z'), { graceEndingSoonMs: 1.5 })).toThrow(TypeError);
    expect(() => licenseExpiryNotice({ ...p, valid_until: 'nope' }, at('2026-01-01T00:00:00.000Z'))).toThrow(TypeError);
  });

  it('agrees with evaluateLicense on every committed vector that reaches a state', () => {
    const file = buildVectors();
    let checked = 0;
    for (const c of file.cases) {
      const r = evaluateLicense({
        envelope: c.envelope,
        installationId: c.input.installation_id,
        keySet: c.trusted_keys ?? file.trusted_keys,
        memory: c.input.memory ?? EMPTY_MEMORY,
        now: new Date(c.input.now),
      });
      if (r.state === 'INVALID') continue;
      const n = licenseExpiryNotice(r.payload, new Date(c.input.now));
      const family = r.state === 'VALID' ? ['ok', 'expiring_soon'] : r.state === 'GRACE' ? ['in_grace', 'grace_ending_soon'] : ['expired'];
      // Memory watermark may move the state later than the bare clock; only the clock-consistent cases are compared.
      if (!c.input.memory?.highestNow) {
        expect(family, c.name).toContain(n.code);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });
});
