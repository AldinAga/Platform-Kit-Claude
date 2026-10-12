# Private registry for `@platform/*`

Verdaccio 6.10.5 on `http://localhost:4873`. `@platform/*` needs a login to read
and to publish, and is never proxied to npmjs (so a public package with the same
name cannot be installed in its place). Everything else is proxied from npmjs.
Only one user can exist (`max_users: 1`).

## Start

Docker (the NAS way; the same `config.yaml`, one named volume
`platform-kit-verdaccio-storage` holding packages and `htpasswd`). Before the
very first start, give the volume to Verdaccio's UID 10001 once (it is created
root-owned); later starts need nothing:

    docker volume create platform-kit-verdaccio-storage
    docker run --rm -v platform-kit-verdaccio-storage:/s busybox:1.36.1 chown -R 10001:65533 /s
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

    npm_config_git_checks=false pnpm -r publish --registry http://localhost:4873

`prepublishOnly` builds, tests and refuses any public npm registry; see the root
`README.md` for why `git-checks` is set through the environment.

## Consume from a project

Put the same two `.npmrc` lines in the project, then
`npm i @platform/licensing @platform/money`. Both packages resolve for ESM and CJS,
and CJS consumers get `index.d.cts` types.

## Local test credentials (localhost only)

Create a throwaway user for the local registry as shown above and keep its
username and password in `infra/verdaccio/LOCAL-CREDENTIALS.md`, which is
gitignored. Never commit registry credentials, and never reuse them elsewhere.

## Backup

Everything that matters is the `storage` directory (packages plus the `htpasswd`
account file). With Docker, archive the pinned volume:

    docker run --rm -v platform-kit-verdaccio-storage:/s -v "$PWD":/b busybox:1.36.1 tar czf /b/verdaccio-storage.tgz -C /s .

Without Docker, copy `infra/verdaccio/storage/`. Backups contain package contents
and the password hash, so keep them off shared drives.

## Synology

Uputstvo za pokretanje registra na Synology NAS-u (DSM 7.2+ sa Container Manager-om).
Komande ostaju na engleskom. `<NAS-IP>` je LAN adresa vašeg NAS-a.

1. **Kopirajte folder na NAS.** Iz `infra/verdaccio/` kopirajte samo
   `docker-compose.yml` i `config.yaml` (nikad lokalni `storage/` folder, jer sadrži
   lokalni nalog i pakete) u npr. `/volume1/docker/verdaccio`, preko File Station-a
   ili komandom:

        scp docker-compose.yml config.yaml <korisnik>@<NAS-IP>:/volume1/docker/verdaccio/

2. **Pokrenite projekat.** Container Manager → Project → Create:
   - Project name: `platform-kit-verdaccio`
   - Path: `/volume1/docker/verdaccio`
   - Source: "Use existing docker-compose.yml"
   - Build/Start.

   Pre prvog starta, jednom preko SSH-a, predajte volumen Verdaccio korisniku
   (UID 10001), jer novi volumen pripada root-u:

        sudo docker volume create platform-kit-verdaccio-storage
        sudo docker run --rm -v platform-kit-verdaccio-storage:/s busybox:1.36.1 chown -R 10001:65533 /s

   Ranije je to radio poseban servis `verdaccio-init`, ali se pokretao pri svakom
   startu projekta i ostajao ugašen, pa je Container Manager slao mejl
   "stopped unexpectedly". Posle starta `platform-verdaccio` mora biti "Running".

3. **Port 4873 samo u LAN-u.** Na ruteru NE pravite prosleđivanje (port forwarding)
   za 4873. Opciono, u DSM-u: Control Panel → Security → Firewall, dodajte pravilo
   koje dozvoljava TCP 4873 samo iz vaše LAN podmreže (npr. `192.168.1.0/24`) i
   odbija ostalo.

4. **Napravite nalog sa svog računara** (ne na NAS-u):

        npm login --auth-type=legacy --registry http://<NAS-IP>:4873

   (npm 12 više nema komandu `adduser`; `npm login` u legacy režimu na Verdaccio-u
   pravi nalog ako još ne postoji.) Lozinku kucate sami; nikome je ne šaljete niti
   je upisujete u chat. Posle prvog naloga registracija je zatvorena
   (`max_users: 1`). Token koji `npm login`
   upiše u vaš `~/.npmrc` važi za ovaj registar; u projektima koji instaliraju
   `@platform/*` potrebne su i linije iz `.npmrc.example` sa NAS adresom umesto
   `localhost`.

5. **Objavite pakete** sa svog računara, iz Platform Kit repozitorijuma:

        cd packages/licensing
        npm publish --registry http://<NAS-IP>:4873/ --@platform:registry=http://<NAS-IP>:4873/
        cd ../money
        npm publish --registry http://<NAS-IP>:4873/ --@platform:registry=http://<NAS-IP>:4873/

   Oba flega su potrebna: lokalni `.npmrc` u repou usmerava scope `@platform` na
   `localhost`, a scope registar ima prednost nad `--registry`, pa bi bez drugog
   flega paket otišao na lokalni registar. `pnpm -r publish` ne prihvata flag za
   scope, zato se objavljuje paket po paket preko npm-a. Build i testovi se
   pokreću sami (`prepublishOnly`), a objava na javni npm registar se odbija.

6. **Bekap.** Osnovni način je arhiva volumena (paketi i `htpasswd`). Preko SSH-a
   na NAS-u, iz foldera projekta:

        cd /volume1/docker/verdaccio
        sudo docker run --rm -v platform-kit-verdaccio-storage:/s -v "$PWD":/b busybox:1.36.1 tar czf /b/verdaccio-storage.tgz -C /s .

   Dobijenu `verdaccio-storage.tgz` ubacite u svoj redovni bekap (npr. Hyper
   Backup zadatak za folder `/volume1/docker/verdaccio`). Komandu možete zakazati
   u Control Panel → Task Scheduler kao korisnik `root`.

   Opciono, direktno u Hyper Backup: volumen leži u
   `/volume1/@docker/volumes/platform-kit-verdaccio-storage/_data`, ali sistemski
   `@docker` folder često nije vidljiv u Hyper Backup-u (ni u File Station-u), pa
   ovaj put možda nećete moći da izaberete. Zato je arhiva iznad osnovni način.

   Bekap sadrži hash lozinke, pa ga čuvajte van deljenih foldera.

### Najčešći problemi

- `EACCES` pri prvoj registraciji (`npm login`): volumen je ostao u vlasništvu
  root-a. Izvršite `chown` komandu iz koraka 2, pa restartujte projekat
  (Project → `platform-kit-verdaccio` → Action → Restart).
- `401` pri `npm i @platform/...`: u `.npmrc` nedostaje linija sa tokenom za NAS
  host, tj. `//<NAS-IP>:4873/:_authToken=<token>` (pored
  `@platform:registry=http://<NAS-IP>:4873`).
