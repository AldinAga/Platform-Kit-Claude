# Changelog

## 0.1.0

- First release. Pairing codes: generation, normalisation and `hashCode`, with shared test
  vectors. See SPEC sections 1 to 5.
- Node-only entry `./pairing/node`: `hashCredential`, `mintCredential` and the constant-time
  `verifyCredential`, which hashes the presented value before any early return. Kept out of
  the browser-safe entries.
- Grant claim contract: `Grant`, `GrantStore<Extra>` and `ClaimFailure` with the precedence
  `not_found`, `used`, `expired`, `wrong_authority`, `tenant_mismatch`, `refused`. `refused`
  is reserved for a product's own claim predicates passed through `Extra`.
- Grant conformance suite at `./pairing/conformance`: `runGrantStoreConformance`, where
  `make()` supplies every id the suite uses so foreign keys and uuid columns hold.
- First-run step contract at `./steps` and its conformance suite at `./steps/conformance`.
- `typesVersions` so CommonJS and `moduleResolution: node10` consumers resolve the subpath
  entries' types.
