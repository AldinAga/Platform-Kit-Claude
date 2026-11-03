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
