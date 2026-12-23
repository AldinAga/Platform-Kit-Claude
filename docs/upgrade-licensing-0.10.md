# Upgrade plan: @platform/licensing to 0.10.0

Draft. Describes the upgrade per product. Nothing is tagged or published, and no product repo is changed by this
document. 0.10.0 is the version in master `package.json`; tag, tarball and `releases.json` entry do not exist yet
(steps 4 to 7 of `docs/releasing.md`). 0.9.3 was never released, so 0.10.0 carries its content.

## What the vendored versions are today (origin/master of each product, 2026-12-23)

| Product | Vendored | Money |
| --- | --- | --- |
| Ugostiteljski POS | 0.9.2 | 0.3.0 |
| Admin Panel | 0.9.2 | none |
| Hotelski sistem | 0.9.1 | 0.3.0 |

Money stays at 0.3.0 everywhere; no bump of it is part of this upgrade.

## What changes for a package user

- `src/` since 0.9.2: only the new pure helper `licenseExpiryNotice` and its exports (`DEFAULT_EXPIRING_SOON_MS`,
  `DEFAULT_GRACE_ENDING_SOON_MS`, types `ExpiryNotice`, `ExpiryNoticeCode`, `ExpiryNoticeOptions`). It is a display
  helper and never an access decision.
- `evaluateLicense`, its result keys, the payload and the signature check are unchanged. `test/consumer-compat.test.ts`
  pins the result keys to the 0.9.2 shape.
- Tarball additions: vectors (rotation, per-state, clock tolerance), `CONSUMER-GUIDE.md`, `RELEASE-NOTES-0.9.md`.
- Hotel only, from 0.9.2: `runLicenseContract` gains a "local clock contract" block and the options
  `{ evaluate, reset, restart }` (without options it behaves as before), and `acceptTrustedTime` returns the memory
  unchanged for a time older than `memory.maxIssuedAt`.

## Order

1. Release 0.10.0 from this repo first (tag on the merge commit, pack, sha512, `releases.json` PR, `KIT_SHA` PR).
   Nobody vendors before the hash is in `releases.json`.
2. Ugostiteljski POS. It already runs `runLicenseContract` with `evaluate`, `reset` and `restart`, so it exercises the
   most of the package.
3. Admin Panel. Same step, its contract test runs without the options.
4. Hotelski sistem last. It moves two versions (0.9.1 to 0.10.0), and its lockfile change needs the owner's approval
   before anything is committed.

Each step is one PR per product: replace the tarball in `vendor/platform/`, change the `file:` reference in
`package.json`, run `pnpm install` so the integrity in `pnpm-lock.yaml` updates, run the product's checks, and run
the vendor check (`tools/check-vendored-licensing.mjs`, see `docs/consumer-vendor-integrity-step.md`). A product that
wants the "expires soon" message then calls `licenseExpiryNotice` in a second change; the bump alone does not need it.

## Risk

- Low for POS and Admin: two new exports, no behaviour change in verification. A name clash is the only compile-time
  risk; a read of the three `origin/master` trees found no use of the new names, no strict schema over the evaluation
  result and no `import *` of the package.
- Medium for the hotel: it picks up the 0.9.2 contract block and the `acceptTrustedTime` guard. A product that calls
  `acceptTrustedTime` with a time before its stored `maxIssuedAt` now gets the memory back unchanged instead of a
  lowered watermark. That is the intended fix; whether the hotel calls it was not checked.
- Known security difference: only in 0.9.1 (hotel). A stale or replayed trusted-time answer could lower the
  `highestNow` watermark below what the stored licences prove; 0.9.2 refuses it. No advisory exists.
- Verification of licences and key rotation did not change in any of the versions; the rotation vectors pass on 0.9.1
  and 0.9.2 tarballs.

## Tests that show it

- Package, this repo: `pnpm test` (all vectors, `expiry-notice.test.ts`, `consumer-compat.test.ts`,
  `clock-watermark.test.ts`). CI job "Build, typecheck and tests".
- Per product, after the bump: its existing licence tests plus `runLicenseContract` (POS runs it with the options;
  Admin and hotel can add the options as a separate change). A product may also feed
  `vectors/license-v1.json` and `vectors/keyset-v1.json` through its own path as `CONSUMER-GUIDE.md` describes.
- Vendor integrity: `node tools/check-vendored-licensing.mjs` against the product, with the default ref (master) or
  the SHA of the releases PR, never the release tag.

## Not part of this plan

No tag, release, tarball or change to POS, Admin Panel or the hotel repo. No hotel lockfile edit before the owner
approves it.
