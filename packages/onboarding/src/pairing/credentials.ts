import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Plaintext device credential, handed to the device exactly once at pairing redemption. */
export function mintCredential(): string {
  return randomBytes(32).toString('hex');
}

/** Only this digest is stored; a database leak then does not yield usable credentials. */
export function hashCredential(credential: string): string {
  return createHash('sha256').update(credential).digest('hex');
}

/**
 * Constant-time check of a presented credential against the stored digest. `timingSafeEqual`
 * throws on unequal lengths, so length is compared first (a length mismatch leaks nothing
 * useful: every valid digest has the same length). A missing stored hash or presented value
 * is simply false, so callers can map every failure to one uniform 401.
 * The presented value is hashed before any early return, so a missing stored hash costs the same
 * digest work as a wrong credential (SPEC section 6).
 */
export function verifyCredential(storedHash: string | null, presented: string | undefined): boolean {
  // Hash first, before any early return: answering "no such device" without the digest work
  // would be measurably faster than a wrong credential for a real one. A non-string presented
  // value is hashed as '' so that path costs the same and still cannot throw.
  const actual = Buffer.from(hashCredential(typeof presented === 'string' ? presented : ''), 'utf8');
  // typeof, not == null: untyped callers (JS, DB drivers) can pass numbers or objects, which would throw below.
  if (typeof storedHash !== 'string' || typeof presented !== 'string') return false;
  const expected = Buffer.from(storedHash, 'utf8');
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}
