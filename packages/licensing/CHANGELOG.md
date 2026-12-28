# Changelog

## 0.10.0

One new exported function and one parsing change: timestamps now accept up to 9 fractional digits (see the Timestamps entry), so a licence or key set that older versions rejected as `bad_format` for its fraction is now accepted. Nothing that was accepted before changes its verdict: states, reasons, memory and all existing vectors are as before. 0.9.3 was never tagged or published, so this release also carries its content (see the 0.9.3 entry below); there is no `licensing-v0.9.3`.

- `licenseExpiryNotice(payload, now, { expiringSoonMs?, graceEndingSoonMs? })`: pure display helper that returns `{ code, msRemaining, thresholdMs }` with `code` one of `ok`, `expiring_soon`, `in_grace`, `grace_ending_soon`, `expired`. Defaults: 7 days before `valid_until`, 24 hours before `grace_until`. It is never an access decision. Also exports `DEFAULT_EXPIRING_SOON_MS`, `DEFAULT_GRACE_ENDING_SOON_MS` and the types `ExpiryNotice`, `ExpiryNoticeCode`, `ExpiryNoticeOptions`. No new vector cases: the vector file describes `evaluateLicense` results and has no field for the notice, so the helper is covered by unit tests (and a test that it agrees with the evaluator's state family on the committed vectors).
- Timestamps: `parseUtc` (licence, key set, memory and trusted-time fields) now accepts 1 to 9 fractional digits, like the request-signature pattern, and truncates to the millisecond. Before, only 1 to 3 digits passed, so a key set or licence stamped with microseconds was `bad_format` here but valid for a verifier that accepts 9. Strings with 1 to 3 digits parse exactly as before. SPEC.md updated.
- Vectors (no code change): `license-v1.json` gains `clock_tolerance_inside_no_watermark`, `clock_tolerance_outside_no_watermark`, `clock_tolerance_inside_watermark`, `clock_tolerance_outside_watermark` (the tolerance boundary, 10 min inclusive, with the reference at `issued_at` and at `memory.highestNow`). Also `trial_valid`, `trial_grace`, `trial_expired` (`trial` follows the dates like `active`); `license-v1.json` 40 to 43 cases, nothing existing changed.
- Guide: CONSUMER-GUIDE gets a section on the local clock tolerance. A step back of up to 70 min (1 ms less) can pass (10 min tolerance plus a watermark that lags the clock by under the 1 h step). A clock put back before each write (about every 69 min) never stores the watermark. The section also says what a consumer must not promise a customer.

## 0.9.3

Never issued: no tag, not in `releases.json`. Its content ships in 0.10.0.

Vectors and guide only, no code change: `license-v1.json` gains `cancelled_is_expired`, `suspended_hard_lock_no_modules`, `cancelled_hard_lock_no_modules` and 8 `rotation_*` cases, `keyset-v1.json` gains 4 key-chain rotation cases (`license-v1.json` 25 to 36 cases, `keyset-v1.json` 20 to 24); CONSUMER-GUIDE gets a table of vectors per state (valid, grace, expired, suspended, cancelled, `clock_rollback`; revoked has none because the hub sends an unsigned 403), how a consumer feeds them through its own path, and a section on what a consumer checks at key rotation (a retired key is not revoked; a compromised key is removed from the set). Consumer overview of 0.9.x: `RELEASE-NOTES-0.9.md`.

## 0.9.2

Contract and guide only; the verifier itself is unchanged except one guard in `acceptTrustedTime`. A product on 0.9.1 that does not run the new contract block loses nothing; it just cannot prove the clock protection with one test.

- `runLicenseContract(t, { evaluate, reset, restart })`: new "local clock contract" block of 4 cases. (1) An expired licence does not come back when the clock is set back into its valid period. (2) Grace does not come back after expiry. (3) A rollback by less than the tolerance does not reopen grace. (4) After a clock set far ahead and put right the product is locked (`clock_rollback`) and a newer signed licence recovers it. Without options it checks the library with its own in-memory store. With them it drives the product's real path and fails a product that does not persist the memory `evaluateLicense` returns, keeps it only in RAM, stores only the three old fields, or merges it by the larger value (case 4 fails exactly for that).
- `it` of the test API may return a Promise; `evaluate`, `reset` and `restart` may be async. `evaluate` requires both `reset` and `restart` (it throws otherwise). `restart` is called after every evaluation.
- `acceptTrustedTime` returns the memory unchanged for a time older than `memory.maxIssuedAt` (it cannot be the real time); an equal time is accepted.
- `CONSUMER-GUIDE.md` ships in the tarball (memory storage and merge, recovery against the hub's hourly re-sign, `expired_keyset`, contract wiring, what not to do).

Neither the POS gateway nor the hotel hub runs `runLicenseContract` today (checked in both repos), so wiring it is new work in each. What to change, exactly:

1. Vendor 0.9.2 (tarball plus the `releases.json` sha512, `KIT_SHA` of the release) and keep their other 0.9.1 changes (memory persisted after every evaluation with `highestNow`, atomic `memoryStore.update`).
2. Add one contract test file and call `runLicenseContract({ describe, it }, { evaluate, reset, restart })`:
   - `evaluate({ envelope, installationId, keySet, now })`: the product's own path from stored record to result. It must load the memory from the product's durable store, call `evaluateLicense`, store the memory it returns (when not `INVALID`) through the same save the request path uses, and return the evaluation. It must not call `evaluateLicense` with a hand-made memory.
   - `reset()`: empties the stored verifier memory and the stored licence for the contract's installation.
   - `restart()`: drops every RAM copy (cached memory object, singleton service state) so the next `evaluate` reads from the store.
3. POS gateway (`apps/site-gateway/src/licensing/`): `licence-store.ts` `mergeMemory` (lines 90-96) must carry `highestNow` with the rule in the guide (the copy with the newer `maxIssuedAt` owns it), `saveMemory` must not drop it, and `evaluate` in the test goes through `LicenceManager` (`runEvaluation`, which saves memory after every non-`INVALID` evaluation) over an in-memory SQLite, with `reset` clearing the memory row and `restart` building a new `LicenceStore`/`LicenceManager` on the same database. Case 4 fails while `saveMemory` merges by the larger `highestNow`.
4. Hotel hub (`apps/hotel-api/src/licensing/licence.service.ts`): evaluation must write the returned memory (it currently does not write on evaluate; only `lastServerTime` is saved at `:364-375`) through `store.saveMemory`, with the same ownership rule for `highestNow`; `evaluate` in the test is the service's evaluate method over the test database, `reset` truncates the licence record, `restart` constructs a new service instance with the same store.
5. Expect the first run to fail until 3 and 4 are done; that is the point of the contract. Do not make it pass by editing the contract options (a `restart` that does nothing, a `reset` that skips the memory).

## 0.9.1

- Adapter: memory updates of one store are serialised and each one's timeout starts when it starts. Limits: a timed-out update is not cancelled and may still finish while the next runs, so "never two at once" holds only while updates answer within `storeTimeoutMs`; with `storeTimeoutMs: null` a stuck update blocks the queue for good, so at most 8 are in the queue (1 running and 7 waiting) and the rest are dropped with an `onMemoryError` (`memory store update queue is full`), and `flushMemory()` then never resolves. `check()` still returns before the write, so a short-lived process must `await checker.flushMemory()` before it exits, or the lowering is lost. The timeout message now reads `memory store update timed out`.

## 0.9.0

Adapter: optional `memoryStore: { update(fn) }` and `onMemoryError` on `createLicenceChecker`. After a check whose answer was just verified (signature, product, client, nonce sent now, freshness; never a rejected answer or a transport error), the adapter calls `update` with a function that applies `acceptTrustedTime` to the memory with that answer's signed `issued_at`, so the clock watermark below is lowered when the clock was wrong and an honest user is not left locked out. It runs in the background: `check()` and its decision never wait for it (a `close` is never delayed, also with `storeTimeoutMs: null`); a failure or stall goes to `onMemoryError`.

What a consumer must do for the watermark (this release carries it; the fix is open until they do):

- Persist the memory `evaluateLicense` returns, including `highestNow`, after every successful evaluation, and pass it back on the next one. A store that copies named fields only (POS `mergeMemory`) must carry `highestNow`; a service that does not write memory on evaluate (hotel `licence.service`) must start to.
- Pass `memoryStore` to `createLicenceChecker`. Its `update(fn)` must read, apply `fn` and write back as one atomic step (a transaction, or the lock `evaluateLicense`-and-save uses), and write the result DIRECTLY. A save that merges by keeping the larger value (POS `saveMemory`) undoes the lowering, and the same merge undoes it for a NEWER licence too (the larger `highestNow` of the old one wins), so it needs a separate direct path for this call; and a copy loaded earlier and saved later (load, then save) would overwrite a revision or `maxIssuedAt` that evaluate stored in between, letting an old active licence pass again.
- Vendor this version: older ones neither compute nor keep the field.

Fix: setting the local clock back after expiry revived a licence. Rollback detection looked only at `issued_at` and the server time, and offline there is no server time.

- `VerifierMemory.highestNow` (optional): the local clock watermark. `evaluateLicense` returns it; a clock below it minus the tolerance is `clock_rollback`, and the state is read at the later of the clock and the watermark, so a clock set back by under the tolerance cannot improve the state. It is capped 1 ms after that licence's `grace_until` (an expired licence stays expired; a clock once far ahead cannot lock a licence beyond its own end) and moves at most once per `WATERMARK_STEP_MS` (1 h) of clock progress, so a store writes about once an hour, not on every evaluation. It never falls except through recovery.
- Recovery for an honest user (clock set far ahead, or corrected back; the lock can start right after a write, e.g. a clock put back 11 minutes after it): a licence issued after everything seen before (`issued_at` above `maxIssuedAt`) ends the old watermark, and `acceptTrustedTime(memory, time)` lowers it to a time the caller proved with a signed licence-check answer (`issued_at` of an answer `verifySignedLicenseCheck` accepted). Never pass the local clock or an unsigned server header.
- Memory without the field keeps working. This fix protects nothing unless the consumer PERSISTS the memory `evaluateLicense` returns, with the new field, and feeds it back on the next evaluation (as `highestRevision` already needs). A consumer that does not store memory on evaluate (or whose store drops unknown fields, like a merge that copies three named fields) is still open.
- Limit of the protection: up to one step (1 h) of rollback is possible before the watermark catches up, and a clock that is put back before every write (about every 69 minutes) never stores it, so the licence does not necessarily end at the cap. This lowers the gain from rolling the clock back; it does not remove it. Server time, a newer licence or a signed check answer (`acceptTrustedTime`) are the exact sources.

## 0.8.0

Optional `expires_at` on a key set (`KeySet`, `KeySetPayload`, part of the signed bytes). Sets without it behave exactly as before.

- `acceptKeySet(signed, trusted, now?)`: with a clock, a set whose `expires_at` has been reached is refused as `expired_keyset` (after the signature check). Without a clock nothing is enforced, so a chain can be walked old to new. The trusted set's own expiry is never consulted: an expired set can still accept its successor.
- `evaluateLicense` returns `INVALID` / `expired_keyset`, and `verifySignedLicenseCheck` returns `expired_keyset`, once `now` reaches the trusted set's `expires_at` (a malformed stored value counts as expired).
- `checkLicense` treats `expired_keyset` like `unknown_key`: it fetches the key chain and retries once. The adapter holds with an alarm; no alarm when the key source itself failed (`detail: 'fetch_failed'`).
- Recommended term for the publisher: about 400 days after `issued_at` (the owner rotates the signing key yearly or on suspicion, by hand), with an alarm 30 days before `expires_at` at the hub; a set that is not renewed in time puts every client on the new version into hold.
- A set whose `expires_at` is not a UTC timestamp after `issued_at` is `bad_format` (and `signKeySet` throws).
- Review follow-up: the key store contract says the whole `KeySet` incl. `expires_at` must be stored (the in-memory store is tested for it); `license-v1.json` (4 cases) and `license-check-v1.json` (5 cases) gain `expired_keyset` cases, a case may carry its own `trusted_keys`; the contract tests (`contract.ts`) check it for licence and check; two tests that did not prove what they claimed are fixed (signature before expiry; the `bad_format` half now signs over the bad value).
- Rollout: publish a set with `expires_at` only after every consumer runs a version that enforces it. An older version accepts the set but drops the field and checks no expiry.
- Vectors: `keyset-v1.json` gains cases with an optional `now` field (a runner that ignores `now` fails those cases, so runners must pass it as the third argument).

## 0.7.1

First release of `@platform/licensing/adapter` meant for products (0.7.0 was never adopted; keep it out of new work).

BREAKING compared with 0.7.0 (nobody consumed it):

- `KeyStore.save` returns `boolean | Promise<boolean>`; only an explicit `true` means saved. A store that answers nothing is a `lost_race` (loud), no longer "saved".
- `LicenceUnavailable.cause`, `decision.cause` and `saveError` are sanitised `{ name, message, code, cause? }` (`safeCause`, one level deep), never the raw client error.
- `check()` decides first and waits for the key save at most one `storeTimeoutMs` (with `storeTimeoutMs: null`, without limit); the outcome of a save that runs on after that is not reported.

## 0.7.0

New entry point `@platform/licensing/adapter` (additive; the main entry is unchanged). Spec: `docs/plans/2026-12-22-licence-adapter-spec.md`.

- `classifyResponse`: 2xx gives the parsed JSON; 401/403 and other 4xx throw `LicenceRefusal` (status, code), 429 `LicenceBackoff` (`retryAfterMs`), 5xx, redirects and unreadable bodies `LicenceUnavailable`.
- `KeyStore` (`save(next, expectedIssuedAt)` is a compare-and-save that returns `false` on a lost race) and `saveIfNewer` (saves only a strictly newer key set; calls on one store run in order, a lost race reloads, so a revoked key cannot be trusted again by an out-of-order save), `createMemoryKeyStore`.
- `parseRetryAfter` accepts whole seconds or an HTTP date only and caps both at 24 h. Errors carry a `licenceError` brand, so `decideError` works across two copies of the package; a raw error thrown by the transport becomes `LicenceUnavailable`; a failed key fetch keeps its class (401/403 alarm, 429 with `retryAfterMs`). `check()` returns `saveError` instead of losing the decision when the store fails; `decide` holds with an alarm on an unknown state; `grace_until` stays in `outcome.payload`, not in the decision.
- `decide(outcome)`: grant for `active`, close ONLY for a verified `inactive`, hold for `outage` and `rejected` (alarm for every rejection except `unknown_key` with `detail: fetch_failed`). `decideError(error)`: always hold; alarm only for a refusal.
- Fourth review round: `check()` decides before saving and waits for the save at most one `storeTimeoutMs` (a stuck store cannot delay a `close`; `storeTimeoutMs: null` turns that off); `LicenceUnavailable.cause` holds only name, message and code (`safeCause`); `KeyStore.save` returns `boolean`; a signed `result: error` is an outage with a cause; `saveKeySet` for one queued save waits up to 6 x timeout (3 attempts, load and save each).
- Third review round: a key store that fails or hangs on load is `LicenceUnavailable` (hold, cause kept); a timed-out save keeps its place in the chain until the store call really ends (no late rollback on a store without CAS); a 200 with an unknown shape from /v1/keys and a signed `result: error` count as outages (alarm after N); timers are validated (an integer from 1; above 2^31-1 clamped, below 1 or not a number gives the default); Retry-After 0 or a past date gives `null`; worst case to a decision is one load plus one save wait (2 x timeout) plus the transport.
- Second review round: `saveKeySet` (status `saved`, `not_newer`, `lost_race`; a lost race reloads, 3 attempts, then `check()` returns `saveError` with code `save_lost_race`; `timeoutMs` bounds each store call); a shared store MUST implement compare-and-save. Waits are clamped to [0, 24 h] in the parser, in `LicenceBackoff` and in `decideError` (a forged branded error cannot widen it). `decision.cause` carries the underlying error of an outage; `checker.decideError` raises the alarm on the 3rd consecutive outage (`alarmAfterUnavailable`). `storeTimeoutMs` (15 s) on the checker.
- `createLicenceChecker({ transport, keyStore, product, clientId, installationId?, now?, skewMs? })`: `check()` wires `checkLicense`, the key chain and the store, and returns `{ outcome, decision }`; transport errors propagate to `decideError`.

## 0.6.1

- `checkLicense`: a `rejected` outcome for `unknown_key` carries `detail`: `fetch_failed` (the key source could not be read: an outage, hold state) or `unknown_key` (still unknown after the keys were read, or no `fetchKeys`: an alarm). Nothing else changed.

## 0.6.0

Skipped: tagged and hashed, but no consumer uses it; use 0.6.1.

Additive: nothing existing changed. Built from the POS gateway's licence client and the hotel hub's key chain, so they can drop their copies later (separate PRs).

- `checkLicense({ request, keySet, product, clientId, installationId?, now?, fetchKeys?, skewMs? })`: one licence check. Fresh nonce, your `request` callback does the HTTP, the answer is verified with `verifySignedLicenseCheck`; on `unknown_key` it walks `fetchKeys` (`GET /v1/keys?since=`) through `walkKeyChain`, so trust only moves forward along the signed chain, and verifies the same answer again (no second request). Returns `active`, `inactive` (expired, suspended, none), `outage` (result error) or `rejected` with the reason, plus the key set used. A transport error propagates (`request` must throw on non-2xx). A bad `now`, `skewMs`, `product` or `clientId` throws `TypeError` before any request; an empty `installationId` is absent.
- `walkKeyChain({ fetchSince, start, maxPages? })`: walks `GET /v1/keys?since=` accepting sets in order; stale sets are skipped; at most 100 sets per page and `maxPages` clamped to 1..10; stops on a refusal, a page with nothing new, a bad body, a failed fetch or `MAX_KEY_PAGES` (10), and reports why.
- `parseKeySetsResponse(body)`: `{ keySets: [...] }` or the bare latest set, otherwise null.

## 0.5.2

- `signLicenseCheck` and `verifySignedLicenseCheck` no longer use `structuredClone`: under Jest's node environment it returns host-realm objects that `canonicalize` rejects as non-plain. They copy JSON values with their own code: plain objects of any realm accepted, getters read once, a `__proto__` key kept as an own key (as `JSON.parse` and `structuredClone` do, so it is signed and verified, never dropped), at most 10000 nodes and depth 16. Signatures of valid payloads are unchanged. Inputs JSON cannot hold (BigInt, NaN, Infinity, sparse arrays, `undefined` properties, cycles) now give `TypeError` when signing and `bad_format` when verifying, still fail-closed.

## 0.5.1

- `signLicenseCheck` copies the payload before validating it and signs the copy; `verifySignedLicenseCheck` reads `key_id`, `signature` and `now` once (`now` through `Date.prototype.getTime`, so a lying subclass or a getter cannot change what is checked). No format change.

## 0.5.0

- Added `signLicenseCheck` and `verifySignedLicenseCheck` for the signed answer of `POST /v1/licenses/check`
  (Admin Panel `docs/contracts/signed-license-check.md`): payload rules, signature through the key chain,
  rules between fields (a suspended answer carries no modules), `ok: true` means genuine, not licensed (check `payload.result`),
  `TypeError` for an invalid `now` or a `skewMs` outside 0 to 5 minutes, binding to product, client, installation and nonce, 10 minute lifetime plus 5 minute skew. Also exported:
  `CHECK_MAX_AGE_MS` and the types. The payload rules are shared by signer and verifier but not exported.
- Added frozen vectors `vectors/license-check-v1.json` (58 cases) and tests.
- `runLicenseContract` has a third block for the signed check (18 cases).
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
