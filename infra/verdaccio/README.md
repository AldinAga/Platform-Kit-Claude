# Private registry for `@platform/*`

Verdaccio 6.10.5 on `http://localhost:4873`. `@platform/*` needs a login to read
and to publish, and is never proxied to npmjs (so a public package with the same
name cannot be installed in its place). Everything else is proxied from npmjs.
Only one user can exist (`max_users: 1`).

## Start

Docker (the NAS way; the same `config.yaml`, one named volume
`platform-kit-verdaccio-storage` holding packages and `htpasswd`; a one-shot init
service fixes the volume's ownership for Verdaccio's UID 10001):

    docker compose -f infra/verdaccio/docker-compose.yml up -d

On the NAS, replace `localhost` with the NAS host/port in `.npmrc`,
`--registry` and the commands below.

Without Docker (`config.yaml`, data under `infra/verdaccio/storage/`, gitignored):

    npx verdaccio@6.10.5 --config infra/verdaccio/config.yaml --listen 4873

Check it is up (expect `200`):

    curl -s -o /dev/null -w "%{http_code}" http://localhost:4873/-/ping

## Create the account and log in

    curl -X PUT http://localhost:4873/-/user/org.couchdb.user:<name> \
      -H 'content-type: application/json' -d '{"name":"<name>","password":"<password>"}'

The response contains a `token`. Copy `.npmrc.example` to `.npmrc` (gitignored) and
put the token in. Only the first signup works; a second `PUT` returns
`{"error": "maximum amount of users reached"}`.

## Publish

    pnpm -r build
    pnpm -r publish --registry http://localhost:4873 --no-git-checks

## Consume from a project

Put the same two `.npmrc` lines in the project, then
`npm i @platform/licensing @platform/money`. Both packages resolve for ESM and CJS,
and CJS consumers get `index.d.cts` types.

## Local test credentials (localhost only)

- user: `platform-test`
- password: `954faed903ef39f45c525737`

Throwaway values for the registry on this machine. Never reuse them anywhere else.

## Backup

Everything that matters is the `storage` directory (packages plus the `htpasswd`
account file). With Docker, archive the pinned volume:

    docker run --rm -v platform-kit-verdaccio-storage:/s -v "$PWD":/b busybox:1.36.1 tar czf /b/verdaccio-storage.tgz -C /s .

Without Docker, copy `infra/verdaccio/storage/`. Backups contain package contents
and the password hash, so keep them off shared drives.
