# Changelog

## 0.4.0

- Added `@platform/licensing/contract`: `runLicenseContract({ describe, it })`, one contract test for
  signed licence, key-chain signature check, modules and limits, expiry, grace, hard lock, key rotation
  and key revocation. Products run it against their installed version. Nothing in the licence format changed.
- Added README with the decision not to add an `issuer` claim.

## 0.3.0

- Added request signing: `canonicalRequest`, `signRequest`, `verifyRequestSignature`
  and the scheme's constants (header names, timestamp and nonce patterns, clock skew,
  nonce retention). Moved from the Admin Panel's installation API so the server and
  products share one implementation. See SPEC "Potpisani zahtevi".

## 0.2.1

- Reject malformed public keys when signing a key set.
