// Browser-safe entry: nothing re-exported here may import a `node:` builtin.
export type { AuthorityRef, Grant, ClaimFailure, ClaimOptions, ClaimResult, GrantStore } from './grant.js';
export { CODE_ALPHABET, CODE_LENGTH, DEFAULT_TTL_MS, generateCode, normalizeCode, formatCode } from './codes.js';
