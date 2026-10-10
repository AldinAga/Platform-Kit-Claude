# Private registry for `@platform/*`

Verdaccio 6.10.5 on `http://localhost:4873`. `@platform/*` needs a login to read
and to publish, and is never proxied to npmjs (so a public package with the same
name cannot be installed in its place). Everything else is proxied from npmjs.
Only one user can exist (`max_users: 1`).

## Start

Docker (the NAS way, `config.docker.yaml`, named volumes for storage and auth):

    docker compose -f infra/verdaccio/docker-compose.yml up -d

Without Docker (`config.yaml`, data under `infra/verdaccio/storage/`, gitignored):

    npx verdaccio@6.10.5 --config infra/verdaccio/config.yaml --listen 4873

Check it is up (expect `200`):

    curl -s -o /dev/null -w "%{http_code}" http://localhost:4873/-/ping

## Create the account and log in

    curl -X PUT http://localhost:4873/-/user/org.couchdb.user:<name> \
      -H 'content-type: application/json' -d '{"name":"<name>","password":"<password>"}'

The response contains a `token`. Copy `.npmrc.example` to `.npmrc` (gitignored) and
put the token in. A second signup is refused ("maximum amount of users reached").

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

Everything that matters is the `storage` directory (packages) and the `htpasswd`
file (the account). With Docker, copy them out of the volumes:

    docker run --rm -v platform-kit_verdaccio-storage:/s -v "$PWD":/b alpine tar czf /b/verdaccio-storage.tgz -C /s .
    docker run --rm -v platform-kit_verdaccio-auth:/s -v "$PWD":/b alpine tar czf /b/verdaccio-auth.tgz -C /s .

(The volume prefix is the compose project name, normally the folder name; check
with `docker volume ls`.) Without Docker, copy `infra/verdaccio/storage/` and
`infra/verdaccio/htpasswd`. Backups contain package contents and the password
hash, so keep them off shared drives.
