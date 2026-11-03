// Node-only entry: everything here may import `node:` builtins. It also re-exports the
// browser-safe pairing API, so a Node consumer needs this one import. The conformance suite is
// not here: it lives in ./pairing/conformance, so production code never pulls in test helpers.
export * from './index.js';
export { hashCode } from './hash.js';
export { mintCredential, hashCredential, verifyCredential } from './credentials.js';
