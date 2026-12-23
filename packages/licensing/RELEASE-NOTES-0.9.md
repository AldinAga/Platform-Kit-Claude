# @platform/licensing 0.9.x: beleška o izdanju za potrošače

Za programere POS-a, Admin Panela i hotelskog sistema. Svaki red ispod proveren je prema `CHANGELOG.md`, tagovima
`licensing-v0.9.*`, `releases.json`, kodu u `src/` i `origin/master` tri proizvoda (stanje od 2026-12-23).
Tačne korake i obrazloženja nosi `CHANGELOG.md`; ovo je pregled.

## Ukratko

- Ispravka: pomeranje sata unazad posle isteka licence više ne oživljava licencu (0.9.0). Štiti samo potrošača koji
  čuva memoriju koju `evaluateLicense` vrati, zajedno sa poljem `highestNow`.
- Vredi da se vendor-uje 0.9.2. To je poslednja verzija sa tagom i sa hešom u `releases.json`.
- 0.9.3 nikad nije izdata (nema tag ni heš u `releases.json`) i neće biti. Njen sadržaj ulazi u 0.10.0; do tada vendor-uj 0.9.2.
- Razlika u `src/` između tagova: 0.9.1 menja samo `adapter.ts`, 0.9.2 menja `evaluate.ts` (jedan uslov u
  `acceptTrustedTime`) i `contract.ts`, 0.9.3 ne menja kod.

## Po verziji

### 0.9.0 (2026-12-22)

Menja se ponašanje: `evaluateLicense` vraća novo polje memorije `highestNow` (sat najviše viđen na ovom računaru).
Sat ispod njega, umanjen za toleranciju, daje `INVALID` / `clock_rollback`. Polje raste najviše jednom na sat napretka
sata (`WATERMARK_STEP_MS`) i staje 1 ms posle `grace_until` licence, pa istekla licenca ostaje istekla.

Adapter dobija opcioni `memoryStore: { update(fn) }` i `onMemoryError` na `createLicenceChecker`. Posle provere čiji je
odgovor tek potvrđen adapter u pozadini spušta `highestNow` na `issued_at` tog odgovora (`acceptTrustedTime`), da
pošten korisnik sa pogrešnim satom ne ostane zaključan. `check()` ne čeka taj upis.

Šta potrošač mora: sačuvati memoriju posle svake uspešne evaluacije i vratiti je u sledeću, bez gubitka `highestNow`.
Ko ima skladište koje kopira samo imenovana polja, mora da doda to polje. Ko koristi adapter, prosleđuje `memoryStore`
čiji `update(fn)` čita, primenjuje `fn` i piše rezultat direktno, atomski. Spajanje "veća vrednost pobeđuje" poništava
spuštanje.

Ograničenje koje ostaje: do 1 sat pomeranja unazad prođe pre nego što oznaka stigne, pa zaštita smanjuje korist od
pomeranja sata, ne ukida je.

### 0.9.1 (2026-12-22)

Samo adapter. Upisi u memoriju jednog skladišta idu jedan po jedan, a rok `storeTimeoutMs` počinje kad upis krene.
Red čeka najviše 8 upisa (1 aktivan, 7 na čekanju); ostali se odbacuju uz `onMemoryError`. Poruka isteka je sada
`memory store update timed out`. Kratkotrajan proces mora da pozove `await checker.flushMemory()` pre izlaska, inače
spuštanje oznake propada. Sa `storeTimeoutMs: null` zaglavljen upis blokira red zauvek.

Ako ne koristiš `createLicenceChecker` sa `memoryStore`, ova verzija se tebe ne tiče.

### 0.9.2 (2026-12-22)

Ugovorni test i vodič; verifikator je isti osim jednog uslova: `acceptTrustedTime` vraća memoriju nepromenjenu za
vreme starije od `memory.maxIssuedAt` (to ne može biti pravo vreme), a jednako vreme prihvata.

`runLicenseContract(t, { evaluate, reset, restart })` dobija blok "local clock contract" sa 4 slučaja:

1. istekla licenca se ne vraća kad se sat vrati u period važenja,
2. grace se ne vraća posle isteka,
3. pomeraj manji od tolerancije ne otvara grace,
4. posle sata pomerenog daleko unapred i vraćenog proizvod je zaključan (`clock_rollback`), a novija potpisana licenca ga oporavlja.

Sa opcijama blok vozi pravi put proizvoda i obara proizvod koji ne čuva memoriju, čuva je samo u RAM-u, čuva samo tri
stara polja ili je spaja po većoj vrednosti. `evaluate` zahteva i `reset` i `restart`, inače baca grešku. Bez opcija
proverava samo biblioteku nad njenim memorijskim skladištem, pa ne dokazuje ništa o proizvodu. `CONSUMER-GUIDE.md` ulazi
u tarball.

Proizvod na 0.9.1 koji ne pokrene novi blok ništa ne gubi; samo ne može jednim testom da dokaže zaštitu sata.

### 0.9.3 (nije izdata, ulazi u 0.10.0)

Samo vektori i vodič, kod se ne menja. Nema tag `licensing-v0.9.3` ni heš u `releases.json` (provereno 2026-12-23);
sledeće izdanje je 0.10.0 i nosi ovaj sadržaj.

- Stanja: `license-v1.json` dobija `cancelled_is_expired`, `suspended_hard_lock_no_modules`, `cancelled_hard_lock_no_modules`.
- Rotacija ključa: `license-v1.json` dobija 8 slučajeva `rotation_*`, a `keyset-v1.json` 4 slučaja lanca.
- Ukupno: `license-v1.json` ide sa 25 na 36 slučajeva, `keyset-v1.json` sa 20 na 24. `license-check-v1.json` ostaje na 63.
- Vodič: tabela vektora po stanjima (nema vektora za opozvanu instalaciju jer Centar šalje nepotpisan 403) i odeljak
  o rotaciji. Pravilo koje vredi znati: povučen (retired) ključ nije opozvan i licenca potpisana unazad važi do 90 dana;
  kompromitovan ključ se UKLANJA iz skupa.

## Koje verzije su bezbedne za vendor-ovanje

| Verzija | Tag | Heš u `releases.json` | Preporuka |
|---|---|---|---|
| 0.9.0 | da | da | ne, ima 0.9.1 i 0.9.2 |
| 0.9.1 | da | da | prihvatljivo samo za proizvod koji još nema ugovorni blok; menjaj na 0.9.2 |
| 0.9.2 | da | da | ova |
| 0.9.3 | ne | ne | neće biti izdata, čekaj 0.10.0 |

Verzije pre 0.9.0 ne računaju i ne čuvaju `highestNow`. 0.6.0 je preskočena, 0.7.0 niko nije usvojio.

## Ko je na kojoj verziji

Stanje `origin/master` svakog repoa posle `git fetch`, 2026-12-23. Heš iz lockfile-a poklapa se sa `releases.json`
za obe verzije.

| Proizvod | master | Vendor | Ugovorni test | Šta fali do pune zaštite |
|---|---|---|---|---|
| Ugostiteljski POS (`apps/site-gateway`) | `62006bff` | 0.9.2 | `licence-contract.test.ts` sa opcijama `evaluate`, `reset`, `restart` | ništa za 0.9.2; ne koristi `createLicenceChecker`, pa `memoryStore` ne postoji |
| Admin Panel (`admin-api`, `admin-worker`) | `445f383` | 0.9.2 | `licensing-contract.e2e-spec.ts` bez opcija | Samo proverava biblioteku. Admin izdaje licence i ne drži memoriju verifikatora, pa mu opcije verovatno ne trebaju; potvrdi sa vlasnikom repoa |
| Hotelski sistem (`hotel-api`, `hotel-hub`) | `8c6946c` | 0.9.1 | `licensing-contract.spec.ts` u oba, bez opcija | prelazak na 0.9.2 i opcije `evaluate`, `reset`, `restart` u `hotel-api`; `hotel-api` već upisuje `highestNow` posle svake evaluacije |

Napomena uz `CHANGELOG.md` 0.9.2: red "ni POS ni hotel ne pokreću `runLicenseContract`" bio je tačan u trenutku izdanja.
Danas POS ga pokreće sa opcijama, a hotel i Admin bez opcija.

## Kontrolna lista za prelazak

1. Uzmi tarball izdanja. Pakuje se iz taga (`pnpm pack`), vidi `docs/releasing.md`. Kopiraj fajl u `vendor/platform/`
   kopiranjem fajla, ne preusmeravanjem shell-a, i obriši stari tarball.
2. Proveri heš: `node tools/check-vendored-licensing.mjs --releases releases.json vendor/platform/platform-licensing-<verzija>.tgz`
   iz kita. Izlaz 0 znači isti bajtovi, 1 drugačiji fajl, 2 verzija nije u `releases.json`. Heš za 0.9.2 je
   `sha512-G2IBBaV5Sp8BPoAuOFsHr+oCU0Dr8MTb9OrwrJlMCuNpyk/VzzD/1RyK9pjFC3KAujsPNrkcN6HBdL76hfjmTw==`.
3. Promeni `file:` putanju u `package.json`: u POS-u u `pnpm.overrides` korenskog `package.json` i u zavisnostima
   `apps/site-gateway` (tamo piše `0.9.2` kao verzija); u Admin Panelu u `package.json` aplikacija (`admin-api`, `admin-worker`) i korena; u hotelu u `hotel-api` i `hotel-hub`.
4. Pokreni `pnpm install`. U `pnpm-lock.yaml` se menjaju: `specifier` i `version` u svakom importeru, ulaz paketa
   (`resolution.integrity` i `tarball`) i ulaz u snimku. Heš u lockfile-u mora da bude isti kao u `releases.json`.
5. Dodaj ili popravi ugovorni test: `runLicenseContract({ describe, it }, { evaluate, reset, restart })` iz
   `@platform/licensing/contract`. `evaluate` ide kroz pravi put od skladišta do rezultata, `reset` prazni memoriju i
   licencu, `restart` odbacuje svaku kopiju u RAM-u. Ne popravljaj pao test izmenom opcija (prazan `restart`, `reset`
   koji preskače memoriju).
6. Prvo pokretanje može da padne dok skladište ne čuva `highestNow` i ne piše ga direktno; to je cilj testa.
7. Ako proizvod koristi adapter: prosledi `memoryStore` i pozovi `await checker.flushMemory()` pre izlaska iz kratkog procesa.
8. U CI dodaj proveru integriteta (`docs/consumer-vendor-integrity-step.md`) i podigni `KIT_SHA` na kit commit čiji
   `releases.json` navodi verziju koju vendor-uješ.
9. Posle spajanja pokreni `pnpm vendor-check <vendor-dir>` iz kita nad `vendor/platform` svakog proizvoda.

Pravilo: nikad ne briši tag i ne menjaj heš objavljene verzije u `releases.json`.
