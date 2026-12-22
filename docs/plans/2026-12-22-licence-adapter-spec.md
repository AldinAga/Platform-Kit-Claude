# Draft spec: shared licence adapter for gateway and hub

Status: implemented in licensing 0.7.0 (decisions below). Builds on
`checkLicense`, `walkKeyChain` and `parseKeySetsResponse` (licensing 0.6.1).

## Today

The POS gateway (`apps/site-gateway/src/licensing/licence-client.ts`) and the hotel API
(`apps/hotel-api/src/licensing/central-admin.client.ts`, `key-chain.ts`) each hold their own HTTP client
(signed requests, https rule, `ParentRefusal` and `ParentUnavailable`), their own key-chain walk and their
own store. The kit now covers the check itself and the chain walk; the glue between them is still copied.

## What the adapter would own

1. **Transport mapping** (`classify(response) -> body | throws`): 2xx returns the JSON parsed with the caller's
   own realm; 401/403 throws `Refusal` (alarm), 429 throws `Backoff` with Retry-After, 5xx, network and
   timeout throw `Unavailable`; any other 4xx with `{code}` throws `Refusal(code)`. This is the contract
   `checkLicense.request` already requires, written once.
2. **Key store interface** (`KeyStore { load(): KeySet; save(next: KeySet): void }`) with a monotonic rule in the
   adapter: `save` is called only when `next.issued_at` is newer than what `load` returns (concurrent checks).
   The pinned root stays product config; the stored chain is replayed from it at start (`replayKeyChain`
   logic of the hotel hub, moved here).
3. **Decision** (`decide(outcome, held) -> { action: 'grant' | 'close' | 'hold'; alarm: boolean }`), one table:

   | outcome | action | alarm |
   | --- | --- | --- |
   | active | grant (modules, limits, dates from payload) | no |
   | inactive (suspended, expired, none) | close | no |
   | outage | hold | no |
   | rejected, detail fetch_failed | hold | no |
   | rejected, any other | hold | yes |

   `close` is only ever returned for a verified `inactive`. Hard-lock timing (grace, trusted clock) stays in each
   product until the shared hard-lock package (docs/plans/2026-12-21-shared-hard-lock.md).

## What stays in the products

Signing of the installation request (`signRequest`), base URL and https policy, scheduling and backoff timing,
persistence engine, and what "close" does to the tenant.

## Shape

`@platform/licensing/adapter` (new subpath, additive, same tarball): `createLicenceChecker({ transport, keyStore,
product, clientId, installationId? })` returning `check(): Promise<{ outcome, decision }>`. The transport is the
product's fetch-like function returning `{ status, text, retryAfter }` (`retryAfter` is the raw Retry-After header), so the adapter never imports `fetch`.

## Decisions (technical, taken 2026-12-22)

1. **Subpath of `@platform/licensing`** (`@platform/licensing/adapter`), not a new package. Same tarball, one version
   line, one `releases.json` entry, and the adapter is useless without the check it wraps. Shipped as 0.7.0.
2. **Only the signed check and the key chain.** No `GET /v1/license`, no heartbeat: those are the installation API
   with request signing, different in the two products, and not part of what the two copies share today.
3. **The adapter returns `retryAfterMs`, the product schedules.** `LicenceBackoff` carries it (null when the server
   did not say, capped at 24 h); timing and retries stay in the product's scheduler.

Owner decisions needed: none. Nothing here changes what a client sees. `decide()` only says grant, close or hold;
what `close` does (hard lock now, or after a grace period) is each product's existing behaviour and stays out of
scope. If the owner wants a different `close` policy (for example grace before closing), that is a product change
and a separate decision.

## Test plan

A contract test with a fake Central Admin (as in `hosted-check.test.ts`) run by both products in CI, the decision
table as a table-driven test, and the monotonic store with two concurrent checks.

## Added after review

- A shared key store MUST implement compare-and-save (`save(next, expectedIssuedAt)` returns `false` on a lost race): serialisation
  is per store object only. `saveKeySet` tells `saved`, `not_newer` and `lost_race`; `check()` reports `save_lost_race`.
- Waits are clamped to [0, 24 h] everywhere (parser, `LicenceBackoff`, `decideError`); a Retry-After of 0 or a past date is `null`, so the product's own default applies.
- `storeTimeoutMs` (default 15 s) bounds each store load and save.
- `decision.cause` carries the underlying error of an outage; `checker.decideError` raises the alarm on the 3rd consecutive outage
  (`alarmAfterUnavailable`), and any answered check resets the count.

## Added after review 4

- `check()` decides first and waits for the key save at most one `storeTimeoutMs`; a stuck store chain delays a `close` by at most one
  `storeTimeoutMs` (15 s by default), not by the whole queue. With `storeTimeoutMs: null` the delay is unbounded. A save that goes on
  after the wait is not reported (its outcome is lost), only the timeout is.
- Worst case to a decision: one load plus one save wait, 2 x `storeTimeoutMs` (30 s by default), plus the transport. The
  6 x timeout of `saveKeySet` is the inner bound of one queued save, not of `check()`.
- `LicenceUnavailable.cause` is `{ name, message, code }` only (`safeCause`): never the raw client error with its headers.
- `KeyStore.save` returns `boolean`; a store shared between processes must do the comparison in `save`.
