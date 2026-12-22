# CI step for a product repo: vendor integrity

Proposal, to be added by the owner of each product repo (POS, Admin Panel, Hotelski sistem) to its
`.github/workflows/ci.yml`. It fails the build when a tarball in `vendor/platform/` is not byte for byte the one the
kit released (`releases.json`). It needs no install and no secret, and it is pinned to one commit of the kit, so it
does not move when the kit's master does.

Replace `KIT_SHA` with the kit commit named in the hand-over message (a commit that contains `tools/check-vendored-licensing.mjs`
with `--ref` support and a `releases.json` that lists every licensing version the repo vendors). When the repo moves to a new
licensing version, bump `KIT_SHA` in the same PR.

```yaml
      - name: Vendor integrity (platform-licensing matches the kit release)
        env:
          KIT_SHA: 0000000000000000000000000000000000000000   # kit commit, 40 hex characters
        run: |
          set -euo pipefail
          curl -fsSL "https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/${KIT_SHA}/tools/check-vendored-licensing.mjs" -o "$RUNNER_TEMP/check-vendored-licensing.mjs"
          shopt -s nullglob
          files=(vendor/platform/platform-licensing-*.tgz)
          [ "${#files[@]}" -gt 0 ] || { echo "no vendored platform-licensing tarball found"; exit 1; }
          for f in "${files[@]}"; do
            node "$RUNNER_TEMP/check-vendored-licensing.mjs" --ref "$KIT_SHA" "$f"
          done
```

Notes

- Place it after `actions/setup-node` (Node 20 or later) and before the tests. It runs on a GitHub-hosted runner.
- Exit codes of the script: 0 matches, 1 the tarball is not the release, 2 unknown version, bad name or unreadable `releases.json`.
  Any non-zero fails the step.
- The script is downloaded to `$RUNNER_TEMP` and run as a file, not piped into `node`, so a failed download cannot run half a script.
- Only `@platform/licensing` is listed in `releases.json` today. Other `@platform/*` tarballs are not checked yet.
- Local check without network: `node check-vendored-licensing.mjs --releases releases.json vendor/platform/platform-licensing-<version>.tgz`, run from a kit checkout.
