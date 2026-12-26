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
- Low to medium for the hotel: it picks up the 0.9.2 contract block and the `acceptTrustedTime` guard. A product that
  calls `acceptTrustedTime` with a time before its stored `maxIssuedAt` now gets the memory back unchanged instead of a
  lowered watermark. That is the intended fix. On `origin/master` of the hotel no code calls `acceptTrustedTime` (see
  "Findings"), so the guard changes nothing there today; the medium part is the two-version jump and the lockfile
  change.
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

## Findings from the product repos (read-only check, 2026-12-26)

Read from `origin/master` after `git fetch` (POS `d92f2c19`, Hotelski sistem `d2a22a6`, Admin Panel `ee8a140`).
Tarballs were extracted with `git show` into a scratch folder and hashed (size, sha512 base64) in node; nothing in
the product repos was changed.

| Repo | Licensing | Size (bytes) | sha512 matches `releases.json` | Lockfile integrity matches | Copies of the tarball |
| --- | --- | --- | --- | --- | --- |
| Ugostiteljski POS | 0.9.2 | 90854 | yes | yes (`pnpm-lock.yaml:4233`) | one |
| Admin Panel | 0.9.2 | 90854 | yes | yes (`pnpm-lock.yaml:1036`) | one |
| Hotelski sistem | 0.9.1 | 84414 | yes | yes (`pnpm-lock.yaml:1126`) | one |

- POS and Admin vendor the same file: the extracted trees are identical, byte for byte. The hotel is on 0.9.1, so the
  three repos are not on one version. Each repo has exactly one licensing tarball; no old tarballs are left in
  `vendor/`.
- Differences 0.9.1 to 0.9.2, from the tarballs: `package.json` version and the `CONSUMER-GUIDE.md` entry in `files`,
  the new `CONSUMER-GUIDE.md`, `README.md`, `dist/contract.*` (`runLicenseContract(t, options = {})` and the "local
  clock contract" block), `dist/adapter.cjs` and the matching bundled code (two lines in `acceptTrustedTime`:
  `maxIssuedAt` read and `if (trustedMs < issuedMs) return memory`). The type chunks are renamed
  (`evaluate-*.d.ts`, new `hosted-check-*.d.ts`) and the JS chunks are split differently, which is bundler output. The `vectors/`
  and `SPEC.md` are identical in both. The source diff of the tag range (`evaluate.ts`, `contract.ts`) agrees.
- `file:` references: POS wires the tarball through `pnpm.overrides` in the root `package.json:57` and
  `apps/site-gateway/package.json:29` says plain `0.9.2`; the lockfile specifier is the `file:` path, so POS depends on
  the override. Admin has the override at root `package.json:11` and `file:` paths in `apps/admin-api/package.json:17`
  and `apps/admin-worker/package.json:12`, all 0.9.2. The hotel has no override; `apps/hotel-api/package.json:17` and
  `apps/hotel-hub/package.json:18` both point to 0.9.1.
- Imports: all three use the root `@platform/licensing`. `@platform/licensing/contract` is used once in POS
  (`licence-contract.test.ts`, with `reset`, `evaluate`, `restart`), twice in the hotel (`hotel-api` and `hotel-hub`
  contract specs, without options) and once in Admin (`licensing-contract.e2e-spec.ts`, without options).
  `@platform/licensing/adapter` is imported nowhere, so the adapter bundle is not exercised by any product. There is no
  separate keyset export; keyset helpers (`acceptKeySet`, `findKey`, `signKeySet`) come from the root.
- `acceptTrustedTime` and the 0.10 names (`licenseExpiryNotice` and the other new exports) are not used in code in any
  of the three repos; Admin mentions `acceptTrustedTime` in two comments only.
- Other kit packages: POS vendors fiscal-rs 0.1.2, money 0.3.0, onboarding 0.1.0 (all match `releases.json`); the hotel
  vendors money 0.3.0; Admin vendors none.

Corrections this made to the text above: the 0.9.2 changelog says neither POS nor the hotel runs `runLicenseContract`;
that was true when it was written, but on current `origin/master` POS, the hotel and Admin all run it, and only POS
passes the options. The hotel's `acceptTrustedTime` risk is now answered (no caller).

Not checked: whether the vendored `dist/` runs against each product's tests (no install or test run was done), the
product `node_modules`, and the 0.10.0 tarball, which does not exist.

## Not part of this plan

No tag, release, tarball or change to POS, Admin Panel or the hotel repo. No hotel lockfile edit before the owner
approves it.
