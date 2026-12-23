import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateLicense, licenseExpiryNotice, type LicenseEvaluation } from '../src/index.js';
import type { VectorFile } from '../scripts/generate-vectors.js';

// Consumers (POS, Admin Panel, hotel) read the result of evaluateLicense. Adding licenseExpiryNotice must not change
// its shape or its values. Author: Ald1n <https://ald1n.com>
const file: VectorFile = JSON.parse(readFileSync(new URL('../vectors/license-v1.json', import.meta.url), 'utf8'));

const run = (c: VectorFile['cases'][number]): LicenseEvaluation =>
  evaluateLicense({
    envelope: c.envelope,
    installationId: c.input.installation_id,
    keySet: c.trusted_keys ?? file.trusted_keys,
    memory: c.input.memory,
    now: new Date(c.input.now),
  });

// Key sets the 0.9.2 build returned for every case in vectors/license-v1.json (read from the published tarball).
const KEYS_0_9_2: Record<string, string[]> = {
  VALID: ['memory', 'payload', 'state'],
  GRACE: ['memory', 'payload', 'state'],
  EXPIRED: ['memory', 'payload', 'state'],
  INVALID: ['reason', 'state'],
};

const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === 'object') {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
};

describe('consumer compatibility of licenseExpiryNotice', () => {
  it('evaluateLicense still returns exactly the 0.9.2 key set, for every vector case', () => {
    expect(file.cases.length).toBeGreaterThan(30);
    for (const c of file.cases) {
      const r = run(c);
      expect(Object.keys(r).sort(), c.name).toEqual(KEYS_0_9_2[r.state]);
    }
  });

  it('licenseExpiryNotice accepts a frozen payload and leaves it unchanged', () => {
    const valid = file.cases.map(run).filter((r) => r.state !== 'INVALID');
    expect(valid.length).toBeGreaterThan(5);
    for (const r of valid) {
      if (r.state === 'INVALID') continue;
      const copy = structuredClone(r.payload);
      const frozen = deepFreeze(structuredClone(r.payload));
      expect(() => licenseExpiryNotice(frozen, new Date(file.cases[0].input.now))).not.toThrow();
      expect(frozen).toEqual(copy);
    }
  });

  it('the evaluateLicense result is identical before and after calling licenseExpiryNotice', () => {
    for (const c of file.cases) {
      const before = run(c);
      const snapshot = structuredClone(before);
      if (before.state !== 'INVALID') licenseExpiryNotice(before.payload, new Date(c.input.now));
      expect(before, c.name).toEqual(snapshot);
      expect(run(c), c.name).toEqual(snapshot);
    }
  });
});
