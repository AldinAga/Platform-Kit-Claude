export { canonicalize } from './canonicalize.js';
export { toBase64Url, fromBase64Url } from './base64url.js';
export type {
  ExpiryMode,
  SubscriptionStatus,
  LicensePayload,
  LicenseEnvelope,
  Signer,
} from './types.js';
// signPayload is deliberately not exported: it signs any object without the type
// discriminator or issue-time validation (SPEC 5.1, 6).
export {
  generateSigningKeyPair,
  derivePublicKey,
  signLicense,
  verifyPayloadSignature,
} from './signing.js';
export { findKey, signKeySet, acceptKeySet } from './keyset.js';
export type {
  KeySet,
  PublicKeyEntry,
  KeySetPayload,
  SignedKeySet,
  KeySetAcceptance,
  KeySetRejection,
} from './keyset.js';
export { evaluateLicense, EMPTY_MEMORY } from './evaluate.js';
export type {
  LicenseState,
  InvalidReason,
  VerifierMemory,
  EvaluateInput,
  LicenseEvaluation,
} from './evaluate.js';
export { createAccessResolver } from './resolver.js';
export type { AccessRequest, AccessReason, AccessDecision } from './resolver.js';
