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
export { evaluateLicense, acceptTrustedTime, EMPTY_MEMORY, WATERMARK_STEP_MS } from './evaluate.js';
export type {
  LicenseState,
  InvalidReason,
  VerifierMemory,
  EvaluateInput,
  LicenseEvaluation,
} from './evaluate.js';
export { licenseExpiryNotice, DEFAULT_EXPIRING_SOON_MS, DEFAULT_GRACE_ENDING_SOON_MS } from './expiry-notice.js';
export type { ExpiryNotice, ExpiryNoticeCode, ExpiryNoticeOptions } from './expiry-notice.js';
export {
  HEADER_INSTALLATION_ID,
  HEADER_TIMESTAMP,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  MAX_CLOCK_SKEW_MS,
  NONCE_RETENTION_MS,
  TIMESTAMP_PATTERN,
  NONCE_PATTERN,
  canonicalRequest,
  signRequest,
  verifyRequestSignature,
} from './request-signature.js';
export type { RequestParts, SignedRequestHeaders } from './request-signature.js';
export {
  CHECK_MAX_AGE_MS,
  signLicenseCheck,
  verifySignedLicenseCheck,
} from './license-check.js';
export type {
  CheckResult,
  LicenseCheckPayload,
  LicenseCheckEnvelope,
  LicenseCheckRejection,
  LicenseCheckVerdict,
  VerifyLicenseCheckInput,
} from './license-check.js';
export { createAccessResolver } from './resolver.js';
export type { AccessRequest, AccessReason, AccessDecision } from './resolver.js';
export { MAX_KEY_PAGES, MAX_SETS_PER_PAGE, parseKeySetsResponse, walkKeyChain, checkLicense } from './hosted-check.js';
export type { KeyChainStop, KeyChainResult, LicenseCheckOutcome, CheckLicenseInput } from './hosted-check.js';
