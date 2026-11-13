/**
 * 32 hex chars, no dashes. Reusing the same id on every retry is what makes retries idempotent at
 * the PFR itself, not just in our own database. Uses the Web Crypto global so the root entry stays
 * browser-safe.
 */
export function newRequestId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '');
}

export function isRequestId(s: string): boolean {
  return /^[0-9a-f]{32}$/.test(s);
}
