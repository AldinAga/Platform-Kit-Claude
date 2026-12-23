# platform-kit

Shared SDK for the multi-product licensing platform. A pnpm workspace with four
packages:

- `@platform/licensing`: licence and key-set signing and verification, plus the
  installation request-signing scheme (`signRequest`, `verifyRequestSignature`). The
  contract is `packages/licensing/SPEC.md`, with conformance vectors in
  `packages/licensing/vectors/`.
- `@platform/money`: integer minor-unit money arithmetic and formatting.
- `@platform/onboarding`: device pairing codes, grants and credentials, and the first-run
  step contract. The contract is `packages/onboarding/SPEC.md`.
- `@platform/fiscal-rs`: Serbian PFR/ESIR fiscal invoicing. It builds the invoice request,
  checks the input, talks to the PFR device over its local HTTP JSON API, maps the answer and
  decides retries; a mock provider is included. It was extracted from the POS gateway without
  a change in behaviour, and its vectors are the proof. The contract is
  `packages/fiscal-rs/SPEC.md`. **It is not production-certified.** It has never run against a
  Poreska uprava sandbox or a certified L-PFR/V-PFR device, and going live needs that
  certification, a business fiscalization registration and a real API key for the device.

| Package | Version | Entry points | Contract doc |
| --- | --- | --- | --- |
| `@platform/licensing` | 0.9.2 | `.`, `./contract`, `./adapter` | `packages/licensing/SPEC.md` |
| `@platform/money` | 0.3.0 | `.` | none |
| `@platform/format-rs` | 0.1.0 | `.`, `./vectors/format-v1.json` | `packages/format-rs/README.md` |
| `@platform/legal-ids-rs` | 0.1.0 | `.`, `./vectors/legal-ids-v1.json` | `packages/legal-ids-rs/README.md` |
| `@platform/onboarding` | 0.1.0 | `.`, `./pairing`, `./pairing/node`, `./pairing/conformance`, `./steps`, `./steps/conformance` | `packages/onboarding/SPEC.md` |
| `@platform/fiscal-rs` | 0.1.2 | `.`, `./pfr`, `./mock`, `./vectors/pfr-v1.json` | `packages/fiscal-rs/SPEC.md` |

`@platform/licensing` is **Node-only** (Node 20 or later): it uses `node:crypto`
and `Buffer`, so it cannot run in a browser or a bundler's browser build.
`@platform/money` uses no Node APIs but is only tested on Node.

```bash
pnpm install
pnpm test
pnpm test:scripts   # the publish guard's own tests
```

## Publishing

Packages go only to the private Verdaccio registry (`infra/verdaccio/README.md`).
The `@platform` scope is **not** owned on npmjs.org, so a public publish would put
the code where anyone can read it and someone else could squat the name. Each
package's `prepublishOnly` runs `scripts/guard-registry.mjs` (then build and test),
which refuses unless `--registry` names a non-public registry:

```bash
npm_config_git_checks=false pnpm -r publish --registry http://localhost:4873
```

In PowerShell: `$env:npm_config_git_checks='false'; pnpm -r publish --registry http://localhost:4873`.

`git-checks` is turned off through the environment rather than `--no-git-checks`
because pnpm 9.6 forwards that flag to the npm CLI it publishes with, and npm 12
rejects it as an unknown option. There is no `publishConfig.registry`: it would pin
one host and break publishing to the NAS.
