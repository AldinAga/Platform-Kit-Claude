# Licence format, version 1

This document is the contract between the party that signs licences (the Admin
Panel) and every product that verifies them, in any language. It describes what
`@platform/licensing` actually does. Where this text and the reference
implementation could be read differently, the implementation and the vectors win;
report the discrepancy so the text can be fixed.

**An implementation conforms when it produces the expected result for every case in
both `vectors/license-v1.json` (licence evaluation) and `vectors/keyset-v1.json`
(key-set acceptance).** Passing the vectors is necessary; the sections below
explain the behaviour the vectors cannot spell out in full.

Words in capitals (MUST, MUST NOT) are requirements.

## 1. Envelope

A licence is a JSON object:

```json
{
  "format": 1,
  "key_id": "sig-2026-10",
  "payload": { "...": "..." },
  "signature": "<base64url>"
}
```

| Field       | Type   | Meaning                                                                |
| ----------- | ------ | ---------------------------------------------------------------------- |
| `format`    | number | MUST be exactly `1`. Any other value is `bad_format`.                  |
| `key_id`    | string | Selects the public key that verifies `signature`.                      |
| `payload`   | object | The signed licence data (section 2).                                   |
| `signature` | string | base64url (section 4) of the Ed25519 signature over `JCS(payload)`.    |

Unknown fields on the envelope are ignored. The signature covers the payload only,
never the envelope, which is why the signature is not inside the payload: a
verifier in another language canonicalises exactly the object it received under
`payload`.

## 2. Payload

| Field                 | Type                       | Meaning                                                              |
| --------------------- | -------------------------- | -------------------------------------------------------------------- |
| `type`                | string                     | MUST be exactly `"license"`. Any other value, or none, is `bad_format`. |
| `license_id`          | string                     | Identity of the licence.                                             |
| `revision`            | non-negative safe integer  | Monotonic counter; a verifier rejects a revision lower than the highest it has seen. A fractional or negative value, or one above 2^53 - 1, is `bad_format`. |
| `client_id`           | string                     | Client in the Admin Panel.                                           |
| `product`             | string                     | Product key.                                                         |
| `installation_id`     | string                     | Installation the licence was issued to; any other installation rejects it. |
| `subscription_status` | string enum                | `trial`, `active`, `past_due`, `suspended`, `cancelled`.             |
| `modules`             | array of strings           | Keys of the included modules (only included ones; excluded = absent). |
| `limits`              | object of safe integer or `null` | `limit_key -> non-negative safe integer`, or `null` for unlimited. A negative, fractional or larger value is `bad_format`. |
| `issued_at`           | timestamp (section 3)      | Issue time; anchors key validity and clock-rollback protection.      |
| `valid_until`         | timestamp                  | End of the paid term.                                                |
| `grace_until`         | timestamp                  | End of the grace period after `valid_until`.                         |
| `expiry_mode`         | string enum                | `hard_lock` or `safe_mode`.                                          |
| `claims`              | object                     | Product-specific data; opaque to this library. May contain any JSON. |

**Strict values, lenient fields.** A missing field, a field of the wrong type, an
unknown `subscription_status` or an unknown `expiry_mode` is `bad_format`. Unknown
*fields* in the payload and unknown *module keys* in `modules` are ignored (they
are still part of the signed bytes). The distinction is deliberate: a verifier
cannot know whether a status it has never seen means "locked" or "open", so a
new enum value requires a new `format`.

**The `type` discriminator.** Licences and key sets (section 5.1) travel in the
same envelope and may be signed by the same key. `type` is inside the signed bytes,
so a signature made over a key set can never be presented as a licence, or the other
way round: each verifier rejects the other kind as `bad_format`.

**Safe integers.** "Safe integer" means an integer between 0 and 2^53 - 1
inclusive. Above that, two different integers can share one IEEE 754 double, so a
JavaScript verifier and a verifier using 64-bit integers would disagree about the
value.

## 3. Timestamps

Every timestamp (`issued_at`, `valid_until`, `grace_until`, key `active_from` /
`active_until`, key-set `issued_at`, verifier memory) MUST match

```
YYYY-MM-DDTHH:MM:SS[.f]Z      (1 to 9 fractional digits optional, literal Z; digits past the third are truncated to the millisecond)
```

and MUST name a real calendar instant. Anything else is *unparsable*:

- No `Z` suffix, a numeric offset (`+00:00`), a date without time (`2026-01-01`),
  or lower-case letters are unparsable. A zone-less value would be read in local
  time by many parsers and make the verdict depend on the machine.
- `2026-02-30T00:00:00Z` and `2026-11-09T24:00:00Z` match the shape but are not real
  instants (many parsers silently roll them to 2026-03-02 and 2026-11-10). They are
  unparsable. A conforming parser checks that the parsed instant, re-serialised as
  `YYYY-MM-DDTHH:MM:SS`, equals the input's first 19 characters.

Instants are compared as milliseconds since the Unix epoch.

## 4. Cryptography and encodings

### 4.1 Canonical JSON

The signed bytes are the UTF-8 encoding of `JCS(payload)` as defined by
**RFC 8785**:

- Object members sorted by the UTF-16 code units of their names, recursively.
- No insignificant whitespace.
- Strings serialised as JSON with only the mandatory escapes; non-ASCII text
  (`Ć`, `đ`, emoji) is emitted as is, never as `\uXXXX`.
- Numbers serialised as in ECMAScript `JSON.stringify` (shortest round-trip
  form; `-0` becomes `0`; `1e21` becomes `1e+21`).
- Arrays keep their order.

A producer MUST NOT emit an object with two members of the same name, anywhere in
a payload. JCS cannot represent one, and JSON parsers disagree about which value
wins (most keep the last, some the first, some reject), so the signer and a
verifier could be looking at different data under one valid signature.

A signer MUST refuse to canonicalise values JSON cannot represent (`NaN`,
`Infinity`, `undefined`, functions, big integers, non-plain objects such as dates
or maps). The reference signer throws; it never signs something other than what
it was given.

### 4.2 Signature

Ed25519 (RFC 8032) over the canonical bytes. Ed25519 is deterministic, so the same
key and payload always give the same signature; the vectors rely on this.

### 4.3 base64url

Signatures and public keys are base64url (RFC 4648 section 5) **without padding**.
A verifier MUST accept only the canonical encoding: characters from
`A-Z a-z 0-9 - _` only (no `+`, `/`, `=`, whitespace or line breaks), a length that
is not 1 modulo 4, and zero trailing bits, so that decoding and re-encoding gives
the input back. A signature with a second valid spelling is rejected as
`bad_signature`.

### 4.4 Public key

The public key is the **raw 32 bytes** of the Ed25519 public key, base64url
encoded (43 characters). The same canonical-encoding rule as section 4.3 applies: a key with padding, a non-canonical spelling or a decoded length other than 32 bytes does not verify anything. The private key, on the signing side, is PKCS#8 PEM.

## 5. Key sets

A trusted key set is `{ "issued_at": <timestamp>, "keys": [ PublicKeyEntry, ... ] }`.
`issued_at` is the issue time of the signed set the trust came from, or, for the
root set a product pins at install time, the issue time the publisher gave it. The
host MUST store it together with the keys: it is what the replay rule in section
5.1 compares against.

A `PublicKeyEntry`:

| Field          | Type             | Meaning                                         |
| -------------- | ---------------- | ----------------------------------------------- |
| `key_id`       | string           | Matched against the envelope's `key_id`.        |
| `public_key`   | string           | Raw 32-byte key, base64url.                     |
| `active_from`  | timestamp        | First instant the key may have signed.          |
| `active_until` | timestamp / null | Last instant it may have signed; `null` = open. |

**Key lookup** (`findKey`): find the entry whose `key_id` equals the envelope's and
for which `active_from <= at <= active_until` (both bounds inclusive; `null` means
no upper bound), where `at` is the licence's `issued_at`. A key is bound to the
moment of issue, not to the moment of verification: a key whose `active_until` has
passed does not validate licences stamped after that instant, and a key that was
not active yet cannot validate older ones. No match is `unknown_key`.

**Retirement is not revocation.** `issued_at` is written by whoever holds the key,
so a retired key still validates any licence stamped inside its window, including
one signed today and backdated. Giving a key an `active_until` only stops honest
use. A key that is or may be compromised MUST be removed from the set (section
5.1); only removal revokes. What a backdated licence can do is bounded by the
licence span limit (section 6, rule 6): `grace_until` can be at most
`maxLicenseSpanMs` after `issued_at`, so a licence stamped inside an old window has
already run out.

### 5.1 Rotation

A new key set arrives as a signed envelope with the same shape as a licence:

```json
{
  "format": 1,
  "key_id": "...",
  "payload": { "type": "keyset", "issued_at": "<timestamp>", "keys": [ PublicKeyEntry, ... ] },
  "signature": "..."
}
```

**Caller error, not a rejection.** The currently trusted set's `issued_at` must be
a parsable timestamp; otherwise the reference implementation throws (`TypeError`)
before the rules below. The host's stored trust is corrupt, and comparing against
an unparsable value would switch the replay rule off.

A verifier accepts it only through this chain of trust (`acceptKeySet`), in this
order, first failure wins:

1. `format` is `1`, `key_id` and `signature` are strings, `payload` is an object
   whose `type` is exactly `"keyset"`, with a string, parsable `issued_at` and an
   array `keys` -> otherwise `bad_format`.
2. Every entry is well formed: string `key_id` and `public_key`, a parsable
   `active_from`, and `active_until` either `null` or a parsable timestamp ->
   otherwise `bad_format`.
3. `keys` is not empty, no two entries share a `key_id`, and no entry has
   `active_from` later than its `active_until` -> otherwise `bad_format`. An empty
   set would revoke every key for good; a reversed window can never match; a
   duplicate id would make lookup depend on entry order.
4. The signing key is found in the **currently trusted** set by the lookup above,
   with `at` = the set's `payload.issued_at`, **and its entry there has
   `active_until: null`** -> otherwise `unknown_key`. A key that already carries an
   end date is retiring and can no longer sign key sets, even inside its window;
   otherwise whoever held it could backdate a set into that window.
5. The signature over `JCS(payload)` verifies with that key -> otherwise
   `bad_signature`.
6. `payload.issued_at` is strictly later than the trusted set's `issued_at` ->
   otherwise `stale_keyset`. Without this, an older set that still verifies (its
   signer is still trusted) could be replayed to bring back a key a newer set
   removed. Equal is stale: it is the same set again. This rule comes after the
   signature, so `stale_keyset` is only ever reported for an authentic set.

On success the accepted set **replaces** the trusted one entirely, and its
`issued_at` becomes the trusted `issued_at`: the result is
`{ "issued_at": payload.issued_at, "keys": payload.keys }`. A key absent from it is
revoked. Trust moves only this way. A leaked **current** (open-ended) key remains fully
trusted, including for key sets, until a set that drops it has been accepted; this
specification makes no stronger claim.

### 5.2 Signing

The signer refuses, with a `TypeError`, anything a verifier would reject, so a
publisher bug fails at issue time instead of reaching installations:

- `signLicense` checks the payload against section 6 rule 1, that `issued_at`,
  `valid_until` and `grace_until` are parsable, and that `grace_until` is not
  before `valid_until`. It does not check the span limit, which is a per-product
  verifier setting.
- `signKeySet` checks rules 1 to 3 of section 5.1 and additionally that at least
  one key has `active_until: null`. Only an open-ended key can sign the next set
  (rule 4), so a set without one would be the last the installation ever accepts.
  It also requires every entry's `public_key` to decode canonically to exactly 32
  bytes. This check is signer-side only: `acceptKeySet` does not enforce it, so a
  signer in another language must, or a malformed open-ended key would be accepted
  by installations and then break every later set and licence under that `key_id`.
- Both refuse a private key that is not an Ed25519 PKCS#8 PEM.

`derivePublicKey(privateKeyPem)` returns the public key entry value (section 4.4)
for an Ed25519 private key.

## 6. Evaluating a licence

Inputs: the envelope (untrusted, any JSON), the installation's own
`installation_id`, the trusted key set, the verifier's persisted memory, the current
time `now`, a clock tolerance (default **600000 ms**, 10 minutes), and a maximum
licence span `maxLicenseSpanMs` (default **7776000000 ms**, 90 days: the platform
term of 30 days plus 7 days of grace, with room for longer per-product leases; a
product whose lease is longer passes a larger value).

Verifier memory is `{ highestRevision, maxIssuedAt, lastServerTime, highestNow? }`, initially
`{ 0, null, null }`. `maxIssuedAt`, `lastServerTime` and `highestNow` (the local clock watermark, optional: memory
from an older version has none, read as `null`) are timestamps or `null`.

**Caller errors, not licence states.** `now` must be a valid time; `highestRevision`
and `maxLicenseSpanMs` must be non-negative safe integers; a non-null `maxIssuedAt`
`lastServerTime` or `highestNow` must be a parsable timestamp. Otherwise the reference implementation throws
(`TypeError`). Memory is written only by the library, so a bad value means the
caller's storage is corrupt, and silently ignoring it would switch the rollback
guard off. These checks happen before the rules below and do not produce a state.

**Rules, in this order; the first that fires decides:**

| #   | Condition                                                                                                   | Result                      |
| --- | ----------------------------------------------------------------------------------------------------------- | --------------------------- |
| 1   | Envelope is not an object, `format != 1`, `key_id`/`signature` not strings, or the payload is missing a field of section 2, has `type` other than `"license"`, has a wrong type (`revision` must be a non-negative safe integer), has an unknown `subscription_status` / `expiry_mode`, or `limits` has a value that is neither a non-negative safe integer nor `null` | `INVALID` / `bad_format` |
| 1b  | The trusted set has an `expires_at` and `now >= expires_at` (a malformed stored value counts as expired) | `INVALID` / `expired_keyset` |
| 2   | `issued_at` is unparsable, or no key matches `key_id` and is active at `issued_at` (section 5)               | `INVALID` / `unknown_key`   |
| 3   | The signature does not verify (including any malformed or non-canonical signature, or a malformed public key) | `INVALID` / `bad_signature` |
| 4   | `payload.installation_id != installationId`                                                                  | `INVALID` / `wrong_installation` |
| 5   | `payload.revision < memory.highestRevision` (equal is allowed)                                               | `INVALID` / `stale_revision` |
| 6   | `valid_until` or `grace_until` is unparsable, `grace_until < valid_until`, or `grace_until - issued_at > maxLicenseSpanMs` | `INVALID` / `bad_dates`     |
| 7   | `now < max(issued_at, memory.maxIssuedAt, memory.lastServerTime, W) - tolerance` (a `null` is ignored); `W` is `memory.highestNow`, or none when `issued_at > memory.maxIssuedAt` (a newer licence ends the watermark) | `INVALID` / `clock_rollback` |
| 8   | State, see below                                                                                             | `VALID`, `GRACE` or `EXPIRED` |

Rule 6 is written so that an unparsable date can only end in `bad_dates`, never in
`VALID` or `EXPIRED`: if either date is not a number, the check "valid_until is not
after grace_until" fails and the licence is rejected. The span check is written the
same way (`grace_until - issued_at <= maxLicenseSpanMs` must hold), and exactly
`maxLicenseSpanMs` is allowed.

**Rule 8, the state.** `t = max(now, W)`: a clock set back by less than the tolerance cannot improve the state.

1. `subscription_status` is `suspended` or `cancelled` -> `EXPIRED`, whatever the dates.
2. `t <= valid_until` -> `VALID` (the boundary instant is still `VALID`).
3. `t <= grace_until` -> `GRACE` (the boundary instant is still `GRACE`).
4. Otherwise -> `EXPIRED`. One millisecond after `grace_until` is `EXPIRED`.

`past_due` and `trial` are ordinary and follow the dates.

**Memory update.** A successful evaluation (`VALID`, `GRACE` or `EXPIRED`) returns
new memory for the caller to persist:

- `highestRevision = max(memory.highestRevision, payload.revision)`
- `maxIssuedAt` = the later of `memory.maxIssuedAt` and `payload.issued_at`
  (`payload.issued_at` on a tie or when memory has none)
- `lastServerTime` unchanged. The transport fills it from the server's response
  time; this library only reads it.
- `highestNow`: with `candidate = min(now, grace_until + 1 ms)`, and `base` the watermark `W` of rule 7 (none counts as
  minus infinity), the new value is `candidate` when `candidate > base` and (`base` is none, or `candidate` is the cap, or
  `candidate - base >= 3 600 000 ms`); otherwise the stored value is kept. It never falls except on a newer licence
  (rule 7). The cap makes an expired licence stay `EXPIRED`; the step makes a store write about once an hour.
  `acceptTrustedTime(memory, time)` lowers it to `time` when it is higher: the caller passes only the `issued_at` of a
  signed licence-check answer that was accepted (nonce-bound), never the local clock. Consumers MUST persist the
  memory returned by every evaluation, including `highestNow`; without that there is no protection.

Consequence (informative): the watermark lags the clock by less than 3 600 000 ms and rule 7 allows a further 600 000 ms,
so a clock step back of up to 4 200 000 ms minus 1 ms (70 minutes) can pass without `clock_rollback`. The test vectors
`clock_tolerance_*` pin the 600 000 ms boundary (inclusive) with and without `highestNow`.

An `INVALID` result returns no memory and the caller keeps what it had.

## 7. Access resolver

The resolver decides per **action**, not just per module. It is pure: it takes an
evaluation result and a request `{ module, action }` and returns
`{ allowed, reason }`. The product supplies `safeModeAllowed`, the set of action
names that must keep working after expiry (it lives in product code because it is
a legal and operational list, not a commercial one). The library copies the set
when the resolver is created, so later changes to the caller's set do not alter
decisions.

**Rules, first hit wins:**

| #   | Condition                                                                | allowed | reason                |
| --- | ------------------------------------------------------------------------ | ------- | --------------------- |
| 1   | Evaluation state is `INVALID`                                            | false   | `invalid_license`     |
| 2   | `request.module` is not in `payload.modules`                             | false   | `module_not_licensed` |
| 3   | State `VALID`                                                            | true    | `ok`                  |
| 4   | State `GRACE`                                                            | true    | `grace`               |
| 5   | State `EXPIRED` and `expiry_mode = hard_lock`                            | false   | `expired_hard_lock`   |
| 6   | State `EXPIRED`, `expiry_mode = safe_mode`, `request.action` in the set  | true    | `safe_mode_allowed`   |
| 7   | State `EXPIRED`, `expiry_mode = safe_mode`, action not in the set        | false   | `safe_mode_blocked`   |

Rule 2 comes before the state rules on purpose: an expired licence can never grant
a module, not even a "safe" action of it, that was never bought. A state or expiry
mode the implementation does not recognise MUST be denied (`invalid_license`), never
treated as `EXPIRED` and allowed in safe mode: unknown means fail closed.

## Potpisani zahtevi (signed requests)

An installation proves who it is to Centralni admin by signing every request with
the Ed25519 key whose public half was registered at activation. The SDK exports
`canonicalRequest`, `signRequest` and `verifyRequestSignature`; a product that
cannot use the SDK must reproduce this byte for byte.

**Headers:** `X-Installation-Id` (the installation's UUID), `X-Timestamp` (ISO 8601
UTC with a literal `Z`, fractional seconds optional), `X-Nonce` (`[A-Za-z0-9_-]{16,64}`,
never reused), `X-Signature` (base64url, no padding, of the 64-byte signature).

**Signed string:** five lines joined by `\n`, no trailing newline:

1. the HTTP method, upper-cased
2. the request target exactly as sent, path plus query string, not normalised
3. the `X-Timestamp` text, verbatim
4. the `X-Nonce` text, verbatim
5. the SHA-256 of the raw body bytes, lower-case hex (an empty body gives
   `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`)

**Signature:** Ed25519 over the UTF-8 bytes of that string. `signRequest` takes the
private key as the raw 32-byte seed, base64url.

**What the library does not check:** `verifyRequestSignature` is the signature
only. The server must additionally reject a timestamp more than `MAX_CLOCK_SKEW_MS`
(5 min) from its clock and a nonce it has already seen, and keep nonces for at
least `NONCE_RETENTION_MS` (15 min, more than twice the skew, because a captured
request is replayable for the whole window either side of its timestamp).

## 8. Test vectors

`vectors/license-v1.json`:

```json
{
  "format": 1,
  "warning": "TEST KEY ONLY. ...",
  "trusted_keys": { "issued_at": "...", "keys": [ ... ] },
  "cases": [
    {
      "name": "valid",
      "envelope": { ... },
      "input": { "installation_id": "inst-1", "memory": { ... }, "now": "..." },
      "expect": { "state": "VALID" }
    }
  ]
}
```

For each case, evaluate `envelope` with `trusted_keys`, `input.installation_id`,
`input.memory` and `input.now`, with the default tolerance. The result MUST have
`expect.state` and, when `expect.reason` is present, that exact reason. Memory in
the result is not part of the vectors.

The vectors cover each rule above: both boundaries of the term and the grace
period (`boundary_valid_until`, `boundary_grace_until`), unknown fields and
modules, non-ASCII claims (`diacritics_in_claims`), a key not yet active at
`issued_at`, a tampered payload, a foreign installation, a stale revision, an
impossible calendar date, and clock rollback from both a late local clock and a
future `issued_at`. Every `INVALID` reason appears at least once.
`claims_utf16_sort_order` has claim names `"\uFFFF"` and `"😀"`: sorted by UTF-16
code units (section 4.1) the emoji comes first, because its first code unit is the
surrogate `0xD83D`; an implementation that sorts by code point canonicalises
different bytes and gets `bad_signature` for a valid licence.

`vectors/keyset-v1.json`:

```json
{
  "format": 1,
  "warning": "TEST KEYS ONLY. ...",
  "cases": [
    {
      "name": "accept",
      "trusted": { "issued_at": "...", "keys": [ ... ] },
      "signed": { "format": 1, "key_id": "...", "payload": { ... }, "signature": "..." },
      "expect": { "ok": true, "key_set": { "issued_at": "...", "keys": [ ... ] } }
    }
  ]
}
```

For each case, run `acceptKeySet(signed, trusted)` (section 5.1), or `acceptKeySet(signed, trusted, now)` when the case has a `now` field (a UTC timestamp). When
`expect.ok` is `true` the result MUST be acceptance with exactly `expect.key_set`;
otherwise it MUST be rejection with exactly `expect.reason`. Each case carries its
own `trusted` set. The cases cover acceptance, an untrusted signer, a retiring
signer (rule 4), a tampered payload, an empty set, a duplicate `key_id`, a reversed
window, replay at an equal and at an older `issued_at` (rule 6), and a correctly
signed payload whose `type` is `"license"`. A set may carry an optional `expires_at` (UTC, after
`issued_at`, exclusive end of its trust). It is enforced only when a clock is given: with `now` at or after
`expires_at` the result is `expired_keyset`; the signature is checked first, and the TRUSTED set's own
`expires_at` is never consulted, so an expired set can still accept its successor. The verifiers
(`evaluateLicense`, `verifySignedLicenseCheck`) refuse with `expired_keyset` once `now` reaches the trusted
set's `expires_at`. A vector case may carry its own `trusted_keys`, which replaces the file's for that case (the licence and check files use it for the expiry cases). A publisher should give a set about 400 days (the key is rotated yearly or on suspicion) and raise an
alarm 30 days before `expires_at`; a set not renewed in time puts every client that checks it into hold. Rollout: publish a set with `expires_at` only after every consumer runs a version that enforces it; an older version accepts the set but drops the field and checks no expiry. A `KeyStore` must persist the whole set including `expires_at`. Every rejection reason appears at least once.

### The vector keys

The signing keys for the vectors are deterministic and **for tests only**. Each
private key is PKCS#8 DER made of the hex prefix
`302e020100300506032b657004220420` followed by a 32-byte seed:

| `key_id`            | Seed (hex)                                                         |
| ------------------- | ------------------------------------------------------------------ |
| `test-vector-key`   | `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f` |
| `test-vector-key-2` | `202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f` |

Because Ed25519 is deterministic, regenerating the files gives identical bytes. A
product MUST NEVER add these keys to a production trusted set; anyone can sign with
them.

Regenerate both files with `pnpm --filter @platform/licensing vectors`; the package
tests fail if either committed file differs from a fresh generation.
