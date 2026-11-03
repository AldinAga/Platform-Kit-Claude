# @platform/onboarding: pairing, credentials and first-run steps, version 0

This document describes what `@platform/onboarding` guarantees through each of its entry
points: `@platform/onboarding`, `./pairing`, `./pairing/node`, `./pairing/conformance`,
`./steps` and `./steps/conformance` (section 4 says which runs where). Where this text and the reference implementation could be read differently, the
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

The package has six entry points. The three browser-safe ones use `globalThis.crypto` (Web
Crypto) where they need randomness and import no Node builtin, with or without the `node:`
prefix. The package declares `"sideEffects": false`.

| Entry | Runs in | Exports |
| --- | --- | --- |
| `@platform/onboarding` | browser and Node | everything in `./pairing` and `./steps` |
| `@platform/onboarding/pairing` | browser and Node | code format (§1-2), grant types (§7) |
| `@platform/onboarding/pairing/node` | Node only | all of `./pairing`, plus `hashCode` (§3) and the credential helpers (§6), which need `node:crypto` |
| `@platform/onboarding/pairing/conformance` | Node only, in tests | `runGrantStoreConformance` and its types (§8), which need `node:assert` |
| `@platform/onboarding/steps` | browser and Node | the first-run step contract (§9) |
| `@platform/onboarding/steps/conformance` | Node only, in tests | `runStepConformance` (§9), which needs `node:assert` |

Both conformance entries export the same `ConformanceTestApi` type for their optional `t`
argument: `{ describe, it }`, where `it.skip` is optional.

Every subpath resolves its types under TypeScript `moduleResolution` `node16`/`nodenext`,
`bundler`, and the legacy `node10` (a CommonJS project with no `moduleResolution`, such as
a NestJS app with `"module": "commonjs"`). The last one ignores `exports`, so the package
also carries `typesVersions` pointing each subpath at its CommonJS declarations
(`dist/**/*.d.cts`), and the root `types` field at `dist/index.d.cts`. There is deliberately
no `"*"` fallback: it would rewrite the root `types` path too and break the root import.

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
  length. A server MUST answer every such failure with the same 401. It hashes the
  presented value before any early return, so a missing stored hash costs the same digest
  as a wrong credential.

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
6. `refused`: reserved for the product's own predicates (below). It ranks last, so a product
   predicate is consulted only for a claim the base contract would let through.

The `ClaimFailure` union lists the reasons in this order.

Product predicates. `GrantStore<Extra extends object = {}>` takes
`opts?: { expectedTenantId?: string } & Extra` (`ClaimOptions<Extra>`). A product puts its
own claim conditions in `Extra`, checks them in the same conditional write, and answers
`refused` when one fails. A refused claim also MODIFIES NOTHING. Extra's members SHOULD be
optional with "absent means no extra condition": the conformance suite exercises only the base
contract and never passes them. POS uses this to bind a claim to a gateway announcement
(`announceId`, `announceSecret`).

Store contract:

- `claim` MUST be one atomic conditional write (one `UPDATE ... WHERE code_hash = $hash
  AND claimed_at IS NULL AND expires_at > $now AND <authority match> AND <tenant match,
  when expectedTenantId is given> AND <Extra predicates> ... RETURNING`, with the returned
  row checked), never read-then-write. Of two concurrent claims of one code, exactly one
  succeeds and the other gets `used`.
- A failed claim MODIFIES NOTHING. After `expired`, `wrong_authority`, `tenant_mismatch` or
  `refused` the grant is unchanged and stays claimable by whoever is entitled to it. A store whose
  single UPDATE matches no row may run a second, read-only query to name the reason.
- On success the store sets `claimedAt = now` and `claimedDeviceId` (it mints the device)
  and returns the updated grant.
- The store uses the `now` argument for the expiry comparison and for `claimedAt`, never its
  own clock (`Date.now()`, SQL `now()`). The caller decides the instant, and the conformance
  suite relies on that to test the expiry boundary.

## 8. Conformance suite

`runGrantStoreConformance(make, { concurrency }, t?)` is exported from
`@platform/onboarding/pairing/conformance` (it needs `node:assert`). Call it from the
implementation's own Jest or Vitest file. It uses the runner's global `describe`/`it`,
or the `t` argument when given (required under Vitest without `globals`), and does not import a test runner. `make` returns
`{ store, ids, seed, read }`; `seed` stores a grant under `hashCode(code)`, `read` returns the
stored grant.

`ids` is `{ tenantId, otherTenantId, gatewayId, otherGatewayId, claimedDeviceId,
grantId(i) }`, and every id the suite uses comes from it. The adopter supplies them because
only its database knows what it accepts: a store with uuid and foreign-key columns rejects an
invented id with a driver error (Postgres `22P02`, `23503`) instead of answering
`tenant_mismatch` or `wrong_authority`. Each value MUST be valid and satisfy the store's
foreign keys, so `make()` creates the rows first: two tenants, two gateway devices and one
device for the grant seeded as already claimed. `gatewayId` and `claimedDeviceId` MUST belong to `tenantId`, because the
suite seeds grants of `tenantId` with them. `otherGatewayId` is only ever presented as a foreign
claimer, never stored on a grant, so it may belong to either tenant. `grantId(i)` MUST be stable per `i` and
distinct across `i`; one harness receives at most 25 grants (`i` = 0..24). The suite always
passes `id`, `tenantId` and `expiresAt` to `seed`; the store fills every other field.

Pass `concurrency: true` only for stores that really arbitrate concurrent claims (a real
database does). With `false` the race case is registered through `it.skip`, or, on a runner
without `skip`, as a passing case whose name ends in `(skipped: concurrency opted out)`, so
the opt-out stays visible in the report. The package's own test runs the suite against deliberately
broken stores to prove it can fail. The in-memory reference store is test-only and is not
exported.

## 9. Steps (first-run wizard)

`@platform/onboarding/steps` (browser-safe, also re-exported from the root) defines the
contract for a "first run" list of setup steps. A product supplies its own steps; the
guarantees below are the same for all of them.

A `StepDefinition<Ctx>` has a unique `key`, a `title`, a `skippable` flag, `isDone(ctx)`,
`run(ctx, input)` and an optional `isSkipped(ctx)`. `run` returns
`{ status: 'done', resultRef }` or `{ status: 'refused', message }`. A refusal is the
expected answer to bad input and MUST NOT be thrown. A `FirstRunPlan<Ctx>` is an ordered
array of steps.

Pending rule. `firstPendingStep(plan, ctx)` returns the key of the first step, in plan
order, that is neither done nor skipped, or `null` when none is left. A step counts as
skipped only when `skippable` is true and `isSkipped(ctx)` returns true. The product's
context knows what the owner skipped; the contract stores nothing. A required step stays
pending even if `isSkipped` says true, and a step without `isSkipped` is never skipped.

Idempotency rule. `run` MUST be idempotent: running it again with the same input leaves
the same observable state and returns `done` again. `isDone` MUST be true after a `done`
run, and it SHOULD be derived from the product's data instead of a separate flag.

Conformance. `runStepConformance(plan, opts, t?)` is exported from
`@platform/onboarding/steps/conformance` (Node-only, it needs `node:assert`) and is
called from the product's own Jest or Vitest file, with the same `t` rules as section 8.
`opts` holds `makeCtx` (a fresh context per step), `inputs` (input by step key), `observe`
(a snapshot of everything observable) and an optional `equal(a, b)` that throws when two
snapshots differ (default: `assert.deepStrictEqual`). The product owns `observe` and
`equal`, because only it knows what is state and what is noise. For each step it registers
one test that requires `isDone` to be false on the fresh context, runs the step, checks
`isDone`, runs it again, and requires a `done` result both times, equal snapshots, and
`isDone` still true. The first check exists because a step whose `isDone` is always true and
whose `run` does nothing would otherwise pass: it is idempotent by construction, yet it is
never shown as pending and proves nothing about `run`. So `makeCtx` MUST return a context
in which no step of the plan is done yet. The supplied input MUST succeed:
a first-run refusal, or a missing input for a step, fails that step's test and names the
step. `observe` must return a copy, not a live object, or the two snapshots cannot differ.

## 10. Adopting in a product

A product keeps its own tables and column names and maps them in its `GrantStore`. The
package's field names do not change per product. For POS (`device_pairing_codes`):

| `Grant` field | POS column | Note |
| --- | --- | --- |
| `id` | `id` (uuid) | |
| `tenantId` | `tenant_id` (uuid, FK `tenants`) | |
| `locationId` | `location_id` (uuid, nullable) | |
| `productKey` | none | constant `'pos'` |
| `deviceType` | `device_type` (enum) | |
| `authority` | `authority_device_id` (uuid, FK `devices`) | `null` means `{kind:'cloud'}`; a value means `{kind:'local', deviceId}` |
| `stationId` | `kitchen_station_id` (uuid, nullable) | |
| `displayName` | `display_name` | |
| `expiresAt` | `expires_at` | |
| `claimedAt` | `redeemed_at` | |
| `claimedDeviceId` | `redeemed_device_id` (uuid, FK `devices`) | the device the store mints in the same transaction |
| (lookup key) | `code_hash` | `hashCode(code)`, §3 |

The store compares `expires_at` with the `now` argument and writes `redeemed_at = now`. It
MUST NOT read `Date.now()`, `new Date()` or SQL `now()` inside `claim`, or the conformance
expiry cases test the wrong clock.

POS's own predicates (the announcement binding on `located_announce_id` / `located_at`) go in
`Extra` and answer `refused` (§7). POS's conformance `make()` inserts two tenants and three
devices (two gateways and the device of the already-claimed grant; the first gateway and the
claimed-grant device under `tenantId`, the second gateway under either tenant) and returns their uuids as
`ids` (§8); `grantId(i)` returns uuids generated once per harness.
