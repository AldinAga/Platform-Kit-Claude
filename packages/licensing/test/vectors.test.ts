import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateLicense } from '../src/index.js';
import { buildVectors, type VectorFile } from '../scripts/generate-vectors.js';

const file: VectorFile = JSON.parse(
  readFileSync(new URL('../vectors/license-v1.json', import.meta.url), 'utf8')
);

describe('licence test vectors', () => {
  it('committed vectors match a fresh generation', () => {
    expect(buildVectors()).toEqual(file);
  });

  it.each(file.cases)('$name', (c) => {
    const r = evaluateLicense({
      envelope: c.envelope,
      installationId: c.input.installation_id,
      keySet: c.trusted_keys ?? file.trusted_keys,
      memory: c.input.memory,
      now: new Date(c.input.now),
    });
    expect(r.state).toBe(c.expect.state);
    if (c.expect.reason) expect(r).toMatchObject({ reason: c.expect.reason });
  });

  it('covers every InvalidReason at least once', () => {
    const reasons = new Set(file.cases.map((c) => c.expect.reason).filter(Boolean));
    expect([...reasons].sort()).toEqual([
      'bad_dates',
      'bad_format',
      'bad_signature',
      'clock_rollback',
      'expired_keyset',
      'stale_revision',
      'unknown_key',
      'wrong_installation',
    ]);
  });

  it('contains every named case exactly once', () => {
    const names = file.cases.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([
      'valid',
      'boundary_valid_until',
      'grace',
      'boundary_grace_until',
      'expired_hard_lock',
      'expired_safe_mode',
      'suspended_is_expired',
      'cancelled_is_expired',
      'suspended_hard_lock_no_modules',
      'cancelled_hard_lock_no_modules',
      'unknown_fields_and_modules',
      'diacritics_in_claims',
      'claims_utf16_sort_order',
      'bad_format_version',
      'fractional_revision',
      'unknown_key',
      'key_not_yet_active',
      'bad_signature',
      'wrong_installation',
      'stale_revision',
      'bad_dates',
      'impossible_calendar_date',
      'clock_rollback',
      'clock_tolerance_inside_no_watermark',
      'clock_tolerance_outside_no_watermark',
      'clock_tolerance_inside_watermark',
      'clock_tolerance_outside_watermark',
      'future_issued_at',
      'keyset_expires_at_last_instant_before',
      'expired_keyset_at_expires_at',
      'expired_keyset_before_unknown_key',
      'bad_format_before_expired_keyset',
      'rotation_old_key_inside_window',
      'rotation_new_key_after_switch',
      'rotation_retired_key_after_window',
      'rotation_new_key_before_active_from',
      'rotation_compromised_key_removed',
      'rotation_retired_key_backdated_within_span_is_valid',
      'rotation_retired_key_backdated_over_span',
      'rotation_removed_key_backdated_is_refused',
      'trial_valid',
      'trial_grace',
      'trial_expired',
    ]);
  });
});
