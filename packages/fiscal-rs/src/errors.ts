// tsup's CJS entries each inline their own copy of this class, so `instanceof` fails across
// entries. The brand is a registered symbol, identical in every copy, and is what callers test.
const BRAND = Symbol.for('@platform/fiscal-rs/FiscalProviderError');

/**
 * `retryable = false` means the same request will never succeed as-is (e.g. a validation
 * error) and must not be retried automatically -- surfaced as failed_terminal.
 * `retryable = true` covers timeouts, connection failures, and 5xx/"element not ready"
 * responses -- the request is safe to retry with the *same* requestId (per PFR idempotency).
 */
export class FiscalProviderError extends Error {
  readonly [BRAND] = true;

  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly errorCode?: string | number,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'FiscalProviderError';
  }
}

/** Use this, never `instanceof`: it also recognises an error thrown by another copy of the class. */
export function isFiscalProviderError(e: unknown): e is FiscalProviderError {
  return typeof e === 'object' && e !== null && (e as Record<symbol, unknown>)[BRAND] === true;
}
