# Plan: shared hard-lock package (after the first restaurant is live)

Status: planned, not started. Decision of the orchestrator on 2026-12-21: do not touch what works
before production; the POS gateway and the hotel hub are still under review.

## Why

The POS gateway (`apps/site-gateway/src/licensing/`: licence-manager, licence-store, trusted-clock)
and the hotel API (`apps/hotel-api/src/licensing/`: licence.service, licence.store, licence.guard,
key-chain) each hold their own copy of: turning a stored licence into what the app may do
(VALID, GRACE, EXPIRED, INVALID to full, read-only or locked), keeping and refreshing the stored
licence, and a clock that cannot be wound back.

## Shape

A new package or a subpath of `@platform/licensing`, additive, with a conformance test
(`runHardLockContract`) that both products run in CI, as they do for `runLicenseContract`.
Storage stays an interface the product implements. Already shared since 0.6.0: the licence check
(`checkLicense`) and the key chain (`walkKeyChain`).

## Steps

1. Diff the two copies and list what differs on purpose (storage, framework glue) and what is accidental.
2. Extract the common state machine and clock behind interfaces, keep each product's tests green on its own copy.
3. Release as a minor version (docs/releasing.md), then one PR per product that deletes its copy,
   with `pnpm vendor-check` against all three repos.
