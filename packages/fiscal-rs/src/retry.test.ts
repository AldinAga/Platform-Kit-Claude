import { describe, expect, it } from 'vitest';
import { loadVectors } from '../test/vectors.js';
import { DEFAULT_RETRY_POLICY, retryDecision, type RetryPolicy } from './retry.js';

interface RetryCase {
  name: string;
  policy: RetryPolicy;
  steps: { retryable: boolean; expected: { terminal: boolean; delayMs?: number } }[];
}

describe('retryDecision', () => {
  it('retryDecision follows every recorded retry sequence', () => {
    const cases = loadVectors().retry as unknown as RetryCase[];
    expect(cases.length).toBeGreaterThanOrEqual(3);
    for (const c of cases) {
      // A case with no steps would pass while checking nothing.
      expect(c.steps.length, `${c.name} has steps`).toBeGreaterThan(0);
      c.steps.forEach((step, i) => {
        // The attempt count is the number of attempts made so far, so step i is attempt i + 1.
        expect(retryDecision(i + 1, step.retryable, c.policy), `${c.name} attempt ${i + 1}`).toEqual(
          step.expected,
        );
      });
    }
  });

  it('uses the default policy when none is given', () => {
    expect(DEFAULT_RETRY_POLICY).toEqual({ maxAttempts: 5, baseBackoffMs: 3000, maxBackoffMs: 120000 });
    expect(retryDecision(1, true)).toEqual({ terminal: false, delayMs: 3000 });
    expect(retryDecision(5, true)).toEqual({ terminal: true });
  });
});
