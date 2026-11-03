# Onboarding: pairing codes, version 0

This document describes what `@platform/onboarding` guarantees about pairing codes.
Where this text and the reference implementation could be read differently, the
implementation and `vectors/codes.json` win; report the discrepancy so the text can
be fixed. Words in capitals (MUST, MUST NOT) are requirements.

## 1. Code format

- A code is exactly **8** characters from the alphabet
  `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (32 symbols). `0`, `1`, `O` and `I` are absent
  because they cannot be told apart when read aloud or off a screen.
- Codes are generated from 8 random bytes, symbol = `byte % 32`. This is unbiased
  because 32 divides 256. An implementation MUST NOT change the alphabet length
  without changing the mapping.
- A code is displayed as two groups of four (`K7QM 3XPA`).
- A code is valid for **10 minutes** (`DEFAULT_TTL_MS = 600000`) and MUST be
  single-use.

## 2. Normalisation

`normalizeCode` removes every run of whitespace and hyphens and uppercases the
result. It MUST NOT map `0` to `O` or `1` to `I`: those characters are not in the
alphabet, so a mapped value could never match a stored code, and guessing would hide
the typo.

## 3. Hashing

A code is stored only as `hashCode(code)`: lower-case hex SHA-256 of the UTF-8 bytes
of `normalizeCode(code)`. Hashing the normalised form means the typed and the
displayed spelling of one code give the same hash. The expected values in
`vectors/codes.json` were computed with `sha256sum`, independently of the library.

## 4. Entry points and browser safety

- `@platform/onboarding` and `@platform/onboarding/pairing` are browser-safe. They
  use `globalThis.crypto` (Web Crypto) and import no `node:` module.
- `@platform/onboarding/pairing/node` is Node-only. It exports `hashCode`, which
  needs `node:crypto`.

## 5. Test vectors

`vectors/codes.json` holds `normalize` cases (`input` -> `expect`), `format_code`
cases and `hash` cases (`input` -> lower-case hex `sha256`). A conforming
implementation, in any language, produces the expected value for every case.

## 6. Device credentials

- A credential is 32 random bytes as lower-case hex (64 characters), minted by
  `mintCredential()` and shown to the device exactly once, at claim.
- Only `hashCredential(c)` (lower-case hex SHA-256) is stored.
- `verifyCredential(storedHash, presented)` compares digests with a constant-time
  comparison over equal-length buffers. It returns false, never throws, for a null or
  undefined stored hash, an undefined presented value, or a stored hash of the wrong
  length. A server MUST answer every such failure with the same 401.

## 7. Grants and the claim contract

A `Grant` records what a code entitles a device to: `tenantId`, `locationId`,
`productKey`, `deviceType`, `authority` (`{kind:'cloud'}` or
`{kind:'local', deviceId}`), `stationId`, `displayName`, `expiresAt`, and, once claimed,
`claimedAt` and `claimedDeviceId`. `GrantStore.claim(codeHash, by, now, opts?)` returns
`{ok:true, grant}` or `{ok:false, reason}`.

Failure reasons are reported in this precedence, first match wins:

1. `not_found`: no grant has that code hash.
2. `used`: `claimedAt` is set.
3. `expired`: `expiresAt <= now` (the boundary instant is already expired).
4. `wrong_authority`: the grant's authority differs from `by`: the kinds differ, or both
   are local with different `deviceId`.
5. `tenant_mismatch`: `opts.expectedTenantId` is given and differs from the grant's tenant.

Store contract:

- `claim` MUST be one atomic conditional write (one `UPDATE ... WHERE code_hash = $hash
  AND claimed_at IS NULL AND expires_at > now AND <authority match> AND <tenant match,
  when expectedTenantId is given> ... RETURNING`, with the returned row checked), never
  read-then-write. Of two concurrent claims of one code, exactly one
  succeeds and the other gets `used`.
- A failed claim MODIFIES NOTHING. After `expired`, `wrong_authority` or `tenant_mismatch`
  the grant is unchanged and stays claimable by whoever is entitled to it. A store whose
  single UPDATE matches no row may run a second, read-only query to name the reason.
- On success the store sets `claimedAt = now` and `claimedDeviceId` (it mints the device)
  and returns the updated grant.

## 8. Conformance suite

`runGrantStoreConformance(make, { concurrency }, t?)` is exported from
`@platform/onboarding/pairing/node` (it needs `node:assert`). Call it from the
implementation's own Jest or Vitest file. It uses the runner's global `describe`/`it`,
or the `t` argument when given (required under Vitest without `globals`), and does not import a test runner. `make` returns
`{ store, seed, read }`; `seed` stores a grant under `hashCode(code)`, `read` returns the
stored grant. Pass `concurrency: true` only for stores that really arbitrate concurrent
claims (a real database does). The package's own test runs the suite against deliberately
broken stores to prove it can fail. The in-memory reference store is test-only and is not
exported.
