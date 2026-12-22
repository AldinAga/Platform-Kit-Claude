# CI step for a product repo: vendor integrity

Proposal, to be added by the owner of each product repo (POS, Admin Panel, Hotelski sistem) to its
`.github/workflows/ci.yml`. It fails the build when a tarball in `vendor/platform/` is not byte for byte the one the
kit released (`releases.json`). It needs no install and no secret, and it is pinned to one commit of the kit, so it
does not move when the kit's master does.

`KIT_SHA` below is the kit commit that lists licensing up to 0.7.1 in `releases.json`. `platform-money` tarballs are checked by the same script from the kit commit that merged money support (the merge of the PR that added `platform-money` to `releases.json`, named in the hand-over message); a repo that vendors money uses that commit or a later one. A repo that vendors a
newer licensing version uses a later kit commit whose `releases.json` lists it, and bumps `KIT_SHA` in the same PR.

```yaml
      - name: Vendor integrity (platform-licensing matches the kit release)
        env:
          KIT_SHA: 1ef890790fd9092a84944b81dea29a0c4a51f9b3   # kit commit: releases.json lists licensing up to 0.7.1; money needs a later commit (see below)
        run: |
          set -euo pipefail
          curl -fsSL "https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/${KIT_SHA}/tools/check-vendored-licensing.mjs" -o "$RUNNER_TEMP/check-vendored-licensing.mjs"
          shopt -s nullglob
          files=(vendor/platform/platform-licensing-*.tgz vendor/platform/platform-money-*.tgz)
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
- `releases.json` lists `@platform/licensing` and, from money 0.3.0, `@platform/money`. A tarball whose version is not listed fails with exit 2 (so vendoring money 0.2.1 needs a table entry first, or its tgz is not in `vendor/platform`). `onboarding` and `fiscal-rs` are not checked yet. The glob loop skips a pattern with no match (`nullglob`), so a repo without money passes.
- Local check without network: `node check-vendored-licensing.mjs --releases releases.json vendor/platform/platform-licensing-<version>.tgz`, run from a kit checkout.
