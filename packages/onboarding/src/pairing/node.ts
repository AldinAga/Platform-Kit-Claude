// Node-only entry: everything here may import `node:` builtins.
export { hashCode } from './hash.js';
export { mintCredential, hashCredential, verifyCredential } from './credentials.js';
// A consumer runs this in its own Jest or Vitest suite. It uses node:assert, hence this entry.
export { runGrantStoreConformance, type ConformanceHarness } from './conformance.js';
export type { AuthorityRef, Grant, ClaimFailure, ClaimOptions, ClaimResult, GrantStore } from './grant.js';
