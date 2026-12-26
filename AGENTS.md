# AGENTS.md

Platform Kit is a pnpm workspace of shared TypeScript packages (`@platform/*`) for a multi-product licensing platform. Other apps consume them by vendoring packed tarballs, so a change here is a change of a contract with code outside this repo. The repo is public: never commit secrets, tokens, private addresses or personal data.

## Packages

| Path | What it is |
| --- | --- |
| `packages/licensing` | Licence and key-set signing/verification, request signing. Node only. Entries `.`, `./contract`, `./adapter`. |
| `packages/money` | Integer minor-unit money arithmetic and formatting. |
| `packages/format-rs` | Serbian formatting: RSD amounts, amount input, Belgrade dates, plurals, payment labels. |
| `packages/legal-ids-rs` | Serbian legal identifier checks (PIB, JMBG, company number, bank account). |
| `packages/onboarding` | Device pairing codes, grants, credentials, first-run step contract. |
| `packages/fiscal-rs` | Serbian PFR/ESIR fiscal invoicing with a mock provider. Not production-certified. |

Versions live in each `package.json`.

## Commands

Prerequisites: Node 20 or later, pnpm 9.6.0 (`packageManager` in the root `package.json`). Run from the repo root.

```bash
pnpm install --frozen-lockfile
pnpm build          # tsup in every package
pnpm typecheck      # tsc --noEmit
pnpm test           # vitest
pnpm test:scripts   # node --test for the publish guard, vendor-check and the vendored-tarball check
pnpm vendor-check <vendor-dir> [<vendor-dir> ...]   # after pnpm build
```

One package: `pnpm --filter @platform/<name> test` (also `build`, `typecheck`).

`vendor-check` packs every package and compares the result with the `platform-*.tgz` files in the given consumer directories. Exit 1 means content differs; older or unknown versions only warn.

## CI

`.github/workflows/ci.yml` runs on pushes and PRs to `master` (and manually), on a GitHub-hosted runner with Node 20: frozen-lockfile install, build, typecheck, test, `test:scripts`. It does not publish, run `vendor-check` or regenerate vectors. Do not move it to a self-hosted runner (see the header of that file).

## Release and vendoring

Follow [docs/releasing.md](docs/releasing.md). In short: bump the version, changelog and README table in a PR; after the merge tag `<pkg>-v<version>`, build and `pnpm pack` from that commit, record the sha512 in `releases.json` (the document requires this for licensing; the file holds hashes for all six packages), then each product copies the tarball into its `vendor/platform/`.

- Publishing, tagging and releasing are owner actions. Do not do them unless asked.
- Never delete a tag, and never rewrite the `releases.json` hash of a released version.
- `tools/check-vendored-licensing.mjs` is what consumers run against `releases.json` (despite its name, it covers all six packages). Exit 0 match, 1 mismatch, 2 usage error or unlisted version. See [docs/consumer-vendor-integrity-step.md](docs/consumer-vendor-integrity-step.md).
- `scripts/guard-registry.mjs` runs in each package's `prepublishOnly` and refuses to publish without a registry or to a public npm registry. Registry setup: [infra/verdaccio/README.md](infra/verdaccio/README.md).

## Pitfalls

- A `package.json` version is not proof of a release. Check the git tags and `releases.json`.
- The signing vectors script exists only in licensing: `pnpm --filter @platform/licensing vectors` (there is no root `vectors` script). Tests compare the committed vectors with the generator, so commit the regenerated files.
- `format-rs` and `legal-ids-rs` vectors come from `scripts/generate-vectors.mjs` in each package. Keep the generator independent of `src/`; do not derive expected values from the code under test.
- `packages/fiscal-rs/vectors/pfr-v1.json` is recorded by hand and never regenerated. A test pins its SHA-256; any edit is a contract change (SPEC section 10).
- In `fiscal-rs`, test errors with `isFiscalProviderError(e)`, not `instanceof`.
- `fiscal-rs` and `onboarding` keep subpath entries separate to stay browser-safe. A new entry needs `tsup.config.ts`, `exports` and `typesVersions` together; do not add a `"*"` mapping.
- A new package must also be added to the file-name pattern in `tools/check-vendored-licensing.mjs`, to the file list in the consumer CI step and to the README table.
- Line endings are LF (`.gitattributes`). Tarball hashes depend on exact bytes.
- Never commit `.npmrc` or registry credentials. `.npmrc.example` holds a placeholder only.

## Deeper docs

- Overview and publishing: [README.md](README.md)
- Contracts: [licensing](packages/licensing/SPEC.md), [onboarding](packages/onboarding/SPEC.md), [fiscal-rs](packages/fiscal-rs/SPEC.md); [format-rs](packages/format-rs/README.md) and [legal-ids-rs](packages/legal-ids-rs/README.md) READMEs
- Licensing consumers: [CONSUMER-GUIDE.md](packages/licensing/CONSUMER-GUIDE.md), [upgrade to 0.10](docs/upgrade-licensing-0.10.md)
- Per-package history: `packages/<pkg>/CHANGELOG.md`
- Design plans (historical, may be out of date): `docs/plans/`
