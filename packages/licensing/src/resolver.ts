import type { LicenseEvaluation } from './evaluate.js';

export interface AccessRequest {
  module: string;
  action: string;
}

export type AccessReason =
  | 'ok'
  | 'grace'
  | 'invalid_license'
  | 'module_not_licensed'
  | 'expired_hard_lock'
  | 'safe_mode_allowed'
  | 'safe_mode_blocked';

export interface AccessDecision {
  allowed: boolean;
  reason: AccessReason;
}

/**
 * Pure: the caller supplies the evaluation, so no clock or I/O lives here and
 * the same decision can be reproduced in tests and in audit logs.
 * `safeModeAllowed` is product-owned because only the product knows which
 * actions (e.g. check-out) must keep working after expiry.
 */
export function createAccessResolver(opts: {
  safeModeAllowed: ReadonlySet<string>;
}): (evaluation: LicenseEvaluation, request: AccessRequest) => AccessDecision {
  // Copied so the caller mutating its own Set later cannot change decisions.
  const safeModeAllowed = new Set(opts.safeModeAllowed);
  return (evaluation, request) => {
    // Rules are first-hit-wins; order matters. INVALID has no payload to inspect.
    if (evaluation.state === 'INVALID') return { allowed: false, reason: 'invalid_license' };

    // Checked before the state so an expired licence can never grant a module
    // (even a "safe" action) that was never bought.
    if (!evaluation.payload.modules.includes(request.module)) {
      return { allowed: false, reason: 'module_not_licensed' };
    }

    if (evaluation.state === 'VALID') return { allowed: true, reason: 'ok' };
    if (evaluation.state === 'GRACE') return { allowed: true, reason: 'grace' };

    if (evaluation.state === 'EXPIRED') {
      if (evaluation.payload.expiry_mode === 'hard_lock') {
        return { allowed: false, reason: 'expired_hard_lock' };
      }
      // Explicit: an expiry_mode this version does not know must deny, not fall into
      // safe mode (SPEC section 7).
      if (evaluation.payload.expiry_mode !== 'safe_mode') {
        return { allowed: false, reason: 'invalid_license' };
      }
      return safeModeAllowed.has(request.action)
        ? { allowed: true, reason: 'safe_mode_allowed' }
        : { allowed: false, reason: 'safe_mode_blocked' };
    }

    // A state added later must be a compile error here, and fail closed at
    // runtime rather than being mistaken for EXPIRED and allowed in safe mode.
    // Checked on `.state` because the evaluation union groups three states in
    // one member, so the object itself does not narrow.
    const _exhaustive: never = evaluation.state;
    void _exhaustive;
    return { allowed: false, reason: 'invalid_license' };
  };
}
