# Releasing a package

Nothing is published to a registry. Each product (Admin Panel, Ugostiteljski POS, Hotelski sistem)
vendors the tarball into its own `vendor/platform/` and points `package.json` at it.
Example for `@platform/licensing`; other packages work the same with their own name.

1. Branch from master. Bump `version` in `packages/<pkg>/package.json` and add an entry to
   `packages/<pkg>/CHANGELOG.md` and the version in the root `README.md` table.
2. `pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm test && pnpm test:scripts`.
   If the signing vectors changed, `pnpm vectors` and commit the result.
3. Open the PR. The hosted CI job "Build, typecheck and tests" must pass. Merge to master.
4. On the merged master commit: `git tag <pkg>-v<version> && git push origin <pkg>-v<version>`
   (for example `licensing-v0.5.3`).
5. Pack from that commit: `pnpm build`, then in `packages/<pkg>` run `pnpm pack --pack-destination <dir>`
   with `<dir>` on D: (for example `D:\ClaudeData\pk-master-pack-<version>`).
6. Hash it in Node, not through PowerShell redirection:
   `node -e "const c=require('crypto'),f=require('fs');const b=f.readFileSync(process.argv[1]);console.log(b.length,'sha512-'+c.createHash('sha512').update(b).digest('base64'))" <tgz>`
7. For `@platform/licensing`, add the version and hash to `releases.json`, open a PR and merge it.
   The consumer check below reads that file. The tag from step 4 is older than this entry, so its `releases.json`
   does not list the version: never run the check with `--ref <pkg>-v<version>` (exit 2, "not in releases.json").
   Use the default (master) or `--ref <SHA of the merge commit of this releases PR>`, and put that SHA in
   `KIT_SHA` (`docs/consumer-vendor-integrity-step.md`) in the next docs PR.
8. Tell the three product sessions the path, size and hash. Each one:
   - copies the file into `vendor/platform/` (file copy, not shell redirection), removes the old tarball,
   - changes the `file:` reference in `package.json`, runs `pnpm install` so the lockfile updates,
   - runs its own tests (and `runLicenseContract` from `@platform/licensing/contract` for licensing),
   - adds the hash check to its PR checklist and CI (below), and `pnpm vendor-check vendor/platform` is run from this kit before the PR is merged,
   - runs the hash check in its CI or locally:
     `curl -fsSL https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/master/tools/check-vendored-licensing.mjs | node --input-type=module - vendor/platform/platform-licensing-<version>.tgz`
     Exit 1 means the vendored file differs from the release; exit 2 means the version is missing from `releases.json`
     (the message says which ref was read; a release tag never lists its own version, see step 7).
9. When the products have merged, run `pnpm vendor-check <vendor-dir>...` here against each product's
   `vendor/platform` (from origin/master) to confirm all three carry the same content.

Never delete a tag or rewrite `releases.json` for a released version: a changed hash for an old version
means someone vendored a different file.
