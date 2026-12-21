# Changelog

## 0.5.0

- Added `signLicenseCheck` and `verifySignedLicenseCheck` for the signed answer of `POST /v1/licenses/check`
  (Admin Panel `docs/contracts/signed-license-check.md`): payload rules, signature through the key chain,
  binding to product, client, installation and nonce, 10 minute lifetime plus 5 minute skew. Also exported:
  `licenseCheckPayloadProblem`, `CHECK_MAX_AGE_MS` and the types.
- Added frozen vectors `vectors/license-check-v1.json` (26 cases) and tests.
- `runLicenseContract` has a third block for the signed check (15 cases).
- Licence and key-set formats and every existing function are unchanged.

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
