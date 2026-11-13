# Changelog

## 0.3.0

- Added request signing: `canonicalRequest`, `signRequest`, `verifyRequestSignature`
  and the scheme's constants (header names, timestamp and nonce patterns, clock skew,
  nonce retention). Moved from the Admin Panel's installation API so the server and
  products share one implementation. See SPEC "Potpisani zahtevi".

## 0.2.1

- Reject malformed public keys when signing a key set.
