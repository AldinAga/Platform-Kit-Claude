export interface RetryPolicy {
  maxAttempts: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseBackoffMs: 3000,
  maxBackoffMs: 120000,
};

/**
 * `attemptCount` is the number of attempts made so far, including the one that just failed.
 * A non-retryable error is terminal at once; a retryable one is terminal once attempts run out,
 * otherwise it waits base * 2^(attempts-1), capped.
 */
export function retryDecision(
  attemptCount: number,
  retryable: boolean,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
): { terminal: true } | { terminal: false; delayMs: number } {
  if (!retryable || attemptCount >= policy.maxAttempts) return { terminal: true };
  const delayMs = Math.min(
    policy.baseBackoffMs * Math.pow(2, attemptCount - 1),
    policy.maxBackoffMs,
  );
  return { terminal: false, delayMs };
}
