# Draft spec: shared licence adapter for gateway and hub

Status: DRAFT for the orchestrator's decision. No code until confirmed. Builds on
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
product's fetch-like function returning `{ status, headers, text }`, so the adapter never imports `fetch`.

## Open questions for the orchestrator

1. Subpath of `@platform/licensing` or a new `@platform/licence-client` package (a new package means a new tarball per product).
2. Should the adapter also call `GET /v1/license` and the heartbeat, or only the signed check and keys (recommended: only these two for now).
3. Who owns `Retry-After` handling: adapter returns it, product schedules.

## Test plan

A contract test with a fake Central Admin (as in `hosted-check.test.ts`) run by both products in CI, the decision
table as a table-driven test, and the monotonic store with two concurrent checks.
