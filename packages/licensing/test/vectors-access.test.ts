import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAccessResolver, evaluateLicense } from '../src/index.js';
import type { VectorFile } from '../scripts/generate-vectors.js';

// The committed, already-signed vectors run through the access resolver, so a change to
// the licence format or to the resolver that the frozen files do not tolerate fails here.
const file: VectorFile = JSON.parse(
  readFileSync(new URL('../vectors/license-v1.json', import.meta.url), 'utf8')
);
const resolve = createAccessResolver({ safeModeAllowed: new Set(['checkout']) });

function decide(name: string, request: { module: string; action: string }) {
  const c = file.cases.find((x) => x.name === name);
  if (!c) throw new Error(`vector ${name} missing`);
  const evaluation = evaluateLicense({
    envelope: c.envelope,
    installationId: c.input.installation_id,
    keySet: file.trusted_keys,
    memory: c.input.memory,
    now: new Date(c.input.now),
  });
  return resolve(evaluation, request);
}

describe('frozen vectors through the access resolver', () => {
  it('valid licence allows its module', () => {
    expect(decide('valid', { module: 'hotel.core', action: 'open' })).toEqual({ allowed: true, reason: 'ok' });
  });
  it('grace allows and says so', () => {
    expect(decide('grace', { module: 'hotel.core', action: 'open' })).toEqual({ allowed: true, reason: 'grace' });
  });
  it('unknown module is refused', () => {
    expect(decide('valid', { module: 'hotel.channels', action: 'open' })).toEqual({
      allowed: false,
      reason: 'module_not_licensed',
    });
  });
  it('expired hard-lock refuses even the safe action', () => {
    expect(decide('expired_hard_lock', { module: 'hotel.core', action: 'checkout' })).toEqual({
      allowed: false,
      reason: 'expired_hard_lock',
    });
  });
  it('expired safe-mode allows only the listed action', () => {
    expect(decide('expired_safe_mode', { module: 'hotel.core', action: 'checkout' }).reason).toBe('safe_mode_allowed');
    expect(decide('expired_safe_mode', { module: 'hotel.core', action: 'open' }).reason).toBe('safe_mode_blocked');
  });
  it('wrong key, tampered and key not yet active grant nothing', () => {
    for (const name of ['unknown_key', 'bad_signature', 'key_not_yet_active']) {
      expect(decide(name, { module: 'hotel.core', action: 'open' })).toEqual({ allowed: false, reason: 'invalid_license' });
    }
  });
});
