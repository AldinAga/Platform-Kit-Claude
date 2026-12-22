# CI step for a product repo: vendor integrity

Proposal, to be added by the owner of each product repo (POS, Admin Panel, Hotelski sistem) to its
`.github/workflows/ci.yml`. It fails the build when a tarball in `vendor/platform/` is not byte for byte the one the
kit released (`releases.json`). It needs no install and no secret, and it is pinned to one commit of the kit, so it
does not move when the kit's master does.

`KIT_SHA` below is the kit commit whose `releases.json` lists licensing 0.9.2, money 0.3.0, fiscal-rs 0.1.2, onboarding 0.1.0, legal-ids-rs 0.1.0 and format-rs 0.1.0. A repo that vendors a newer version bumps `KIT_SHA` to a later kit commit in the same PR.

```yaml
      - name: Vendor integrity (vendored platform-* tarballs match the kit release)
        env:
          KIT_SHA: e86780b734c42d4bf4664d7171c0e6966a1d729c   # kit commit: releases.json lists licensing 0.9.2, money 0.3.0, fiscal-rs 0.1.2, onboarding 0.1.0, legal-ids-rs 0.1.0, format-rs 0.1.0
        run: |
          set -euo pipefail
          curl -fsSL "https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/${KIT_SHA}/tools/check-vendored-licensing.mjs" -o "$RUNNER_TEMP/check-vendored-licensing.mjs"
          shopt -s nullglob
          files=(vendor/platform/platform-licensing-*.tgz vendor/platform/platform-money-*.tgz vendor/platform/platform-fiscal-rs-*.tgz vendor/platform/platform-onboarding-*.tgz vendor/platform/platform-legal-ids-rs-*.tgz vendor/platform/platform-format-rs-*.tgz)
          [ "${#files[@]}" -gt 0 ] || { echo "no vendored platform tarball found"; exit 1; }
          for f in "${files[@]}"; do
            node "$RUNNER_TEMP/check-vendored-licensing.mjs" --ref "$KIT_SHA" "$f"
          done
```

Notes

- Place it after `actions/setup-node` (Node 20 or later) and before the tests. It runs on a GitHub-hosted runner.
- Exit codes of the script: 0 matches, 1 the tarball is not the release, 2 unknown version, bad name or unreadable `releases.json`.
  Any non-zero fails the step.
- The script is downloaded to `$RUNNER_TEMP` and run as a file, not piped into `node`, so a failed download cannot run half a script.
- `releases.json` lists every kit package (`@platform/licensing`, `money`, `fiscal-rs`, `onboarding`, `legal-ids-rs`, `format-rs`). A tarball whose version is not listed fails with exit 2, so a repo that vendors an older version (for example money 0.2.1) must move to a listed one first. The glob loop skips a pattern with no match (`nullglob`), so a repo that does not vendor a package passes.
- Local check without network: `node check-vendored-licensing.mjs --releases releases.json vendor/platform/platform-licensing-<version>.tgz`, run from a kit checkout.
