import { describe, expect, it } from 'vitest';
import { EMPTY_MEMORY, type LicenseEvaluation } from './evaluate.js';
import { createAccessResolver } from './resolver.js';
import type { ExpiryMode, LicensePayload } from './types.js';

function evaluation(
  state: 'VALID' | 'GRACE' | 'EXPIRED',
  modules: string[],
  expiry_mode: ExpiryMode
): LicenseEvaluation {
  const payload: LicensePayload = {
    type: 'license',
    license_id: 'lic-1',
    revision: 1,
    client_id: 'c-1',
    product: 'hotel',
    installation_id: 'inst-1',
    subscription_status: 'active',
    modules,
    limits: {},
    issued_at: '2026-10-10T08:00:00Z',
    valid_until: '2026-11-09T08:00:00Z',
    grace_until: '2026-11-16T08:00:00Z',
    expiry_mode,
    claims: {},
  };
  return { state, payload, memory: EMPTY_MEMORY };
}

const valid = (modules: string[]) => evaluation('VALID', modules, 'safe_mode');
const grace = (modules: string[]) => evaluation('GRACE', modules, 'safe_mode');
const expiredSafe = (modules: string[]) => evaluation('EXPIRED', modules, 'safe_mode');
const expiredHard = (modules: string[]) => evaluation('EXPIRED', modules, 'hard_lock');

const resolve = createAccessResolver({ safeModeAllowed: new Set(['stay.check_out']) });

describe('createAccessResolver', () => {
  it('denies everything for an INVALID licence', () => {
    // The safe action is listed on purpose: only the INVALID rule can deny it.
    expect(
      resolve(
        { state: 'INVALID', reason: 'bad_signature' },
        { module: 'hotel.core', action: 'stay.check_out' }
      )
    ).toEqual({ allowed: false, reason: 'invalid_license' });
  });

  it('denies a module that is not licensed', () => {
    // EXPIRED + safe_mode + listed action would be allowed if the module rule were gone.
    expect(
      resolve(expiredSafe(['hotel.core']), { module: 'hotel.channels', action: 'stay.check_out' })
    ).toEqual({ allowed: false, reason: 'module_not_licensed' });
  });

  it('allows a licensed module in VALID', () => {
    expect(resolve(valid(['hotel.core']), { module: 'hotel.core', action: 'stay.check_in' })).toEqual(
      { allowed: true, reason: 'ok' }
    );
  });

  it('allows a licensed module in GRACE', () => {
    expect(
      resolve(grace(['hotel.core']), { module: 'hotel.core', action: 'stay.check_in' })
    ).toEqual({ allowed: true, reason: 'grace' });
  });

  it('denies EXPIRED with hard lock', () => {
    expect(
      resolve(expiredHard(['hotel.core']), { module: 'hotel.core', action: 'stay.check_in' })
    ).toEqual({ allowed: false, reason: 'expired_hard_lock' });
  });

  it('allows a listed action when EXPIRED in safe mode', () => {
    expect(
      resolve(expiredSafe(['hotel.core']), { module: 'hotel.core', action: 'stay.check_out' })
    ).toEqual({ allowed: true, reason: 'safe_mode_allowed' });
  });

  it('blocks an unlisted action when EXPIRED in safe mode', () => {
    expect(
      resolve(expiredSafe(['hotel.core']), { module: 'hotel.core', action: 'stay.check_in' })
    ).toEqual({ allowed: false, reason: 'safe_mode_blocked' });
  });

  it('denies an unlicensed module even in VALID', () => {
    expect(resolve(valid(['hotel.core']), { module: 'hotel.channels', action: 'sync' })).toEqual({
      allowed: false,
      reason: 'module_not_licensed',
    });
  });

  it('in safe mode allows only listed actions of licensed modules', () => {
    const r = createAccessResolver({ safeModeAllowed: new Set(['stay.check_out']) });
    expect(
      r(expiredSafe(['hotel.core']), { module: 'hotel.core', action: 'stay.check_out' })
    ).toEqual({ allowed: true, reason: 'safe_mode_allowed' });
    expect(
      r(expiredSafe(['hotel.core']), { module: 'hotel.core', action: 'stay.check_in' })
    ).toEqual({ allowed: false, reason: 'safe_mode_blocked' });
  });

  it('checks the module before the expiry mode (unlicensed under hard lock)', () => {
    expect(
      resolve(expiredHard(['hotel.core']), { module: 'hotel.channels', action: 'sync' })
    ).toEqual({ allowed: false, reason: 'module_not_licensed' });
  });

  it('fails closed on an unknown state', () => {
    const unknown = { ...expiredSafe(['hotel.core']), state: 'REVOKED' } as never;
    expect(resolve(unknown, { module: 'hotel.core', action: 'stay.check_out' })).toEqual({
      allowed: false,
      reason: 'invalid_license',
    });
  });

  it('fails closed on an unknown expiry_mode instead of treating it as safe mode', () => {
    const frozen = evaluation('EXPIRED', ['hotel.core'], 'frozen' as never);
    expect(resolve(frozen, { module: 'hotel.core', action: 'stay.check_out' })).toEqual({
      allowed: false,
      reason: 'invalid_license',
    });
  });

  it('is not affected by later mutation of the caller Set', () => {
    const set = new Set(['stay.check_out']);
    const r = createAccessResolver({ safeModeAllowed: set });
    set.add('stay.check_in');
    expect(
      r(expiredSafe(['hotel.core']), { module: 'hotel.core', action: 'stay.check_in' })
    ).toEqual({ allowed: false, reason: 'safe_mode_blocked' });
  });

  it('hard lock denies even actions listed as safe', () => {
    const r = createAccessResolver({ safeModeAllowed: new Set(['stay.check_out']) });
    expect(
      r(expiredHard(['hotel.core']), { module: 'hotel.core', action: 'stay.check_out' })
    ).toEqual({ allowed: false, reason: 'expired_hard_lock' });
  });
});
