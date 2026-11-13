import { createHash } from 'node:crypto';
import { normalizeCode } from './codes.js';

/**
 * SHA-256 hex of the normalized code: the only form in which a code is stored. Normalising first
 * means 'k7qm-3xpa' typed by a person and 'K7QM3XPA' issued by the server hash to the same value.
 * Node-only (`node:crypto`), so it is exported through `./pairing/node`, never `./pairing`.
 */
export function hashCode(code: string): string {
  return createHash('sha256').update(normalizeCode(code)).digest('hex');
}
