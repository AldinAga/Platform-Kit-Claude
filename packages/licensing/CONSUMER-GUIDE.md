# Vodič za potrošače: @platform/licensing 0.9.2

Za POS gateway, hotel hub i svaki proizvod koji proverava licencu. Kod u primerima je skica, ne gotov modul. Pravila
iza vodiča su u `SPEC.md` (rule 7, 8 i memory update) i u `CHANGELOG.md`.

## 1. Memorija verifikatora (`VerifierMemory`)

```ts
{ highestRevision: number, maxIssuedAt: string | null, lastServerTime: string | null, highestNow?: string | null }
```

`evaluateLicense` ne pamti ništa sam. Svaka uspešna evaluacija (`VALID`, `GRACE`, `EXPIRED`) vraća `memory` koju MORAŠ
da sačuvaš i da vratiš u sledeći poziv. `INVALID` ne vraća memoriju: zadrži staru. Bez toga nema zaštite od starije
licence (`highestRevision`, `maxIssuedAt`) ni od vraćanja sata (`highestNow`).

`highestNow` je watermark lokalnog sata: najviše očitavanje sata uspešne evaluacije, ograničeno na `grace_until + 1 ms`
te licence. Pomera se najviše jednom na `WATERMARK_STEP_MS` (1 h) napretka sata, pa je upis u bazu oko jednom na sat, a
ne po zahtevu. Sat ispod njega minus tolerancija (10 min) daje `INVALID / clock_rollback`; stanje se čita na kasnijem od
sata i watermarka. Polje je opciono: stara memorija bez njega radi.

Granica zaštite (nemoj je prodavati kao više): sat vraćan pre svakog upisa (oko svakih 69 min) nikad ne upiše watermark,
pa zaštita smanjuje korist od vraćanja sata, ne uklanja je. Tačni izvori vremena su server time, novija licenca i
`acceptTrustedTime` (odeljak 3).

## 2. Čuvanje: atomski, trajno, posle svake uspešne evaluacije

1. Čitanje memorije, `evaluateLicense` i upis vraćene memorije idu u JEDNOM koraku: transakcija, ili isti lock koji
   koristi svaki drugi pisac memorije. Dva zahteva koja se preklope ne smeju da upišu staru kopiju preko novije.
2. Memorija mora da preživi restart: skladište je baza ili fajl. RAM keš sme samo kao keš koji se poništi pri upisu.
3. Ako je memorija stigla iz `evaluateLicense` i razlikuje se od one koju si učitao, upiši je. Ako je ista, ne piši
   (zato je upis redak).

Spajanje dva pisca (kad skladište mora da spoji dve kopije; ovo NIJE `max` svih polja):

| polje | pravilo |
| --- | --- |
| `highestRevision` | veće |
| `lastServerTime` | kasnije |
| `maxIssuedAt` | kasnije |
| `highestNow` | ima ga kopija sa NOVIJIM `maxIssuedAt`; pri istom `maxIssuedAt` kasnije od dva |

Razlog: nova potpisana licenca (`issued_at` iznad `maxIssuedAt`) poništava watermark koji je ostavio sat pogrešno
postavljen unapred; ako spajanje zadrži veći stari `highestNow`, pošten korisnik ostaje zaključan kao `clock_rollback`
dok stvarno vreme ne stigne do njega.

Spuštanje watermarka (`acceptTrustedTime`, preko `memoryStore.update(fn)` adaptera) je DIREKTAN upis rezultata, ne
spajanje: kopija koja ga spaja po većoj vrednosti vraća visoku vrednost. Dakle dva puta: `saveEvaluated(memory)` sa
pravilom iz tabele i `update(fn)` koji u jednoj transakciji čita, primeni `fn` i piše rezultat.

## 3. Oporavak pošteno zaključanog korisnika

- Nova potpisana licenca (veći `issued_at`) sama poništava watermark (`evaluateLicense`, pravilo 7); nije potreban
  poseban kod, samo ispravno spajanje iz odeljka 2. Ali "nova" znači novo potpisana, ne samo ponovo preuzeta:
  - Bez veze sa Centralnim Adminom nema oporavka. Korisnik ostaje zaključan (`clock_rollback`) dok stvarno vreme ne
    stigne do watermarka, najduže do `grace_until` te licence.
  - Uz vezu, Centralni Admin (Admin Panel `installation-api.service.ts`, `LICENSE_FRESHNESS_MS` = 1 h, `refreshDue`
    sa `keepTerm`) pri `GET` licence potpiše istu licencu ponovo, sa novim `issued_at` i istim `valid_until`, ako je
    stara sat vremena ili više. Sveža licenca zato stiže oko sat posle sledećeg preuzimanja licence. `heartbeat`
    (`statusOnly`) ne potpisuje po starosti, pa ga ne računaj kao oporavak. Promena statusa pretplate je druga stvar:
    nju Centar izda i na heartbeatu (vidi niže).
  - Isto preuzimanje unutar sat vremena vraća licencu sa istim `issued_at` i watermark se ne oslobađa. Licenca koja
    zaključava (pretplata suspendovana/otkazana ili istekao grace bez safe mode) se ne potpisuje ponovo: njena prava
    odlučuju sat i verifikator.
  - Zato zaključan potrošač (`clock_rollback`) pita Centar na svakom ciklusu, ne samo kad nešto vidi: nova potpisana
    licenca po starosti nastaje samo na `GET /v1/license`, a heartbeat je po starosti nikad ne daje. Prvo preuzimanje posle sat vremena
    starosti donosi novi `issued_at`; ranija preuzimanja ne škode, ali ni ne pomažu.
  - Obnova trajanja (nov `valid_until`) je poseban događaj: kad ostane manje od polovine najdužeg zakupa proizvoda i
    pretplata je u stanju `trial`, `active` ili `past_due`. Polovina se meri od `min(zakup, 90 dana - grace)`, a
    obnova se radi samo dok licenca ističe pre kraja plaćenog perioda.
- Potpisan odgovor na `POST /v1/licenses/check`: u `createLicenceChecker` prosledi
  `memoryStore: { update(fn) }` i `onMemoryError`. Adapter posle PROVERENOG odgovora (potpis, product, client, nonce koji
  si upravo poslao, svežina) poziva `update` sa `acceptTrustedTime(memory, payload.issued_at)`. `check()` ne čeka taj
  upis: kratak proces (skripta, cron) mora da pozove `await checker.flushMemory()` pre izlaska.
- Odgovor se proverava lokalnim satom, pa oporavak preko provere radi tek kad je sat ponovo ispravan.
- `acceptTrustedTime` pozivaš sam samo sa `issued_at` takvog odgovora. Nikad sa lokalnim satom, nepotpisanim `Date`
  headerom ili vremenom iz zahteva. Vreme starije od `maxIssuedAt` odbija sam (vraća memoriju nepromenjenu).

Šta Centar šalje po uzroku (Admin Panel `installation-api.service.ts` i `installation-auth.guard.ts`, provereno u kodu):

- Suspendovana ili otkazana pretplata: `200` sa potpisanom licencom čiji `subscription_status` kaže uzrok. Bez modula je
  samo za proizvod koji nije `safe_mode`; `safe_mode` proizvod zadržava module (verifikator odlučuje).
  Novu licencu Centar izda odmah, čak i na heartbeatu (heartbeat vraća viši `latestRevision`), ali je dobiješ tek
  preuzimanjem licence. Heartbeat sam takođe odgovara `200` za suspendovanu i otkazanu.
- Opozvana instalacija: `403` sa `code: installation_revoked` i telom bez potpisa (nema `payload` ni `signature`).
  To je jedini uzrok bez potpisane licence. Čitaj ga samo kao "ove instalacije više nema", ne kao tvrdnju o pretplati;
  nikakva promena pretplate je ne vraća. Heartbeat ga vraća isto. Adapter ga diže kao `LicenceRefusal` sa tim kodom.
- Neuspelo osvežavanje: `GET` vrati staru licencu sa headerom `X-License-Refresh-Error` (kod greške). To nije greška
  licence; koristi staru i pokušaj ponovo. Na heartbeatu tog headera nema.
- Nema licence: `404` `license_not_found` (instalaciji još nije izdata). Zahtev bez ispravnog potpisa ili istekao:
  `401` `request_unauthenticated`, isto telo za svaki razlog (i za opozvanu instalaciju sa lošim potpisom).
- `GET /v1/license` nosi `ETag` `"<revizija>"` i `Cache-Control: private, no-cache`. Pošalji `If-None-Match`: `304`
  bez tela znači da je tvoja revizija aktuelna. Poredi se posle osvežavanja, pa držalac stare revizije dobija novu
  licencu, ne `304`.
- Odgovor heartbeata: `serverTime`, `latestRevision` (ili `null`), `releaseChannel`, `target`, `metricsDropped`; sa
  `Cache-Control: no-store`. Viši `latestRevision` od tvoje znači da novu licencu treba preuzeti.
- Ponovno potpisivanje (svežina) menja samo `issued_at`; `valid_until` i `grace_until` ostaju isti.

## 4. Skup ključeva i `expired_keyset`

Od 0.8.0 skup ključeva može da nosi `expires_at` (isključivo). Čuvaj CEO skup, uključujući to polje: skladište koje
upisuje samo `issued_at` i `keys` gubi istek posle prvog učitavanja.

- `evaluateLicense` vraća `INVALID / expired_keyset`, a `verifySignedLicenseCheck` `expired_keyset`, kad `now` stigne do
  `expires_at` poverenog skupa. To nije loša licenca: tretiraj kao `unknown_key`. Povuci `GET /v1/keys?since=`,
  prihvati sa `acceptKeySet`, sačuvaj, pa ponovi proveru jednom. Nikad ne dodeljuj module na osnovu ovog odgovora. Ako
  ključeve nije moguće povući: `hold` (zadrži poslednje poznato stanje), sa alarmom kad izvor radi a noviji skup ne
  postoji. `checkLicense` i adapter to rade sami.
- Potrošač koji nema 'hold' (POS gateway, offline kasa) ima dve poštene opcije kad je skup istekao a novi se ne može povući:
  zaključati ili nastaviti na poslednjem stanju. POS gateway NAMERNO zaključava (fail closed): licenca se ne može
  proveriti, pa ne dodeljuje module; alarm ide u log (najviše na 10 minuta), a izlaz je novi potpisani skup sa
  `GET /v1/keys`. Cena je dostupnost: kasa stoji dok veza ne stigne. Ako proizvod to ne sme, mora sam da ima 'hold' sa
  alarmom, a ne da tiho prihvati istekao skup. Nikad ne tretiraj istek kao 'licenca važi'.
- Izdavalac (Centralni Admin) ne sme da uvede `expires_at` na skup bez automatske obnove ili upozorenja 30 dana ranije.
  Skup bez nasleđenika ostavlja svaku offline kasu zaključanom čim istekne, a potrošač to ne može da popravi sam.
  Pre prvog skupa sa istekom: obnova radi, alarm 30 dana ranije stiže ljudima, i svi potrošači su na 0.8.0 ili novijem.
- `acceptKeySet(signed, trusted, now?)`: sa `now` odbija skup čiji je `expires_at` prošao (`expired_keyset`), bez `now` ne
  proverava istek. Istek POVERENOG skupa se ne gleda, pa istekao skup i dalje može da prihvati naslednika.
- `walkKeyChain` ne prosleđuje `now`: staro-ka-novo hoda lanac u kome srednji skup može biti istekao a poslednji važeći.
  Ne dodaj `now` u hodanje ručno. Istek poslednjeg skupa hvata verifikator pri sledećoj proveri (`expired_keyset`). Samo
  kad prihvataš JEDAN skup koji mora da bude tekući (ručno unet skup, uvoz), zovi `acceptKeySet(set, trusted, new Date())`.
- Uvođenje: hub sme da emituje skup sa `expires_at` tek kad svi potrošači rade verziju 0.8.0 ili novije. Starija
  prihvata skup, odbaci polje i ne proverava istek.

## 5. Ugovorni test

Pokreni ugovorni test svojim stvarnim putem licence, ne samo bibliotekom:

```ts
import { describe, it } from 'vitest';
import { runLicenseContract } from '@platform/licensing/contract';

runLicenseContract({ describe, it }, {
  evaluate: ({ envelope, installationId, keySet, now }) => myProduct.evaluateAndStore(envelope, installationId, keySet, now),
  reset: () => myProduct.clearVerifierMemory(),   // prazna memorija pre svakog slučaja
  restart: () => myProduct.dropRamCaches(),       // posle SVAKE evaluacije: sledeća čita iz trajnog skladišta
});
```

`evaluate` mora da prođe kroz isto što i zahtev u produkciji (učitaj memoriju, `evaluateLicense`, sačuvaj vraćenu
memoriju). `reset` i `restart` su obavezni uz `evaluate`; svi mogu biti async. Blok "local clock contract" (stiže sa
izdanjem 0.9.2) pada za proizvod koji: ne čuva memoriju, drži je samo u RAM-u, čuva samo stara tri polja ili
spaja po većoj vrednosti.

## Test-vektori po stanjima

`vectors/license-v1.json` je u tarballu i potpisan je javnim test ključem (`test-vector-key`, seed 0..31, nikad ga ne
veruj u produkciji). Ključ je u samom fajlu (`trusted_keys`), pa svaki slučaj možeš da proveriš bez ičega drugog.

| Stanje | Slučaj | Očekuje |
|---|---|---|
| važeća | `valid`, `boundary_valid_until` | `VALID` |
| grace | `grace`, `boundary_grace_until` | `GRACE` |
| istekla | `expired_hard_lock`, `expired_safe_mode` | `EXPIRED` |
| suspendovana | `suspended_is_expired` (safe_mode, ima module), `suspended_hard_lock_no_modules` | `EXPIRED` |
| otkazana | `cancelled_is_expired`, `cancelled_hard_lock_no_modules` | `EXPIRED` |
| `clock_rollback` | `clock_rollback` (sat pre `issued_at`), `future_issued_at`, `clock_tolerance_outside_no_watermark`, `clock_tolerance_outside_watermark` | `INVALID` / `clock_rollback` |
| tolerancija sata | `clock_tolerance_inside_no_watermark`, `clock_tolerance_inside_watermark` (tačno 10 min unazad) | `VALID` |
| opozvana | nema vektora: Centar šalje `403 installation_revoked` bez potpisa | `LicenceRefusal` iz adaptera |

Opozvanu instalaciju testiraš odgovorom bez tela licence, ne vektorom: `classifyResponse` (adapter) diže
`LicenceRefusal` sa kodom `installation_revoked`; potrošač mora da to pročita kao "instalacije nema", ne kao stanje
pretplate (odeljak 3).

```ts
import { readFileSync } from 'node:fs';
import { evaluateLicense } from '@platform/licensing';

const file = JSON.parse(readFileSync('node_modules/@platform/licensing/vectors/license-v1.json', 'utf8'));
for (const c of file.cases) {
  const r = evaluateLicense({
    envelope: c.envelope,
    installationId: c.input.installation_id,
    keySet: c.trusted_keys ?? file.trusted_keys,
    memory: c.input.memory,
    now: new Date(c.input.now),
  });
  // r.state === c.expect.state, i r.reason === c.expect.reason kad je zadat
}
```

`trusted_keys` iz vektora ubacuješ samo kroz argument `keySet` u testu, kako je gore. Nikad ga ne upisuj u skladište
ključeva proizvoda (ni u test bazu koju koristi pravi put): test ključ bi tamo postao poveren.

Taj ciklus proverava biblioteku, a ne tvoju integraciju. Za tvoj kod: ubaci `c.envelope` i `c.input.now` u svoj
put od skladišta do odluke (isti koji koristi `evaluate` iz ugovornog testa), pa uporedi odluku proizvoda
(`dozvoli`/`zaključaj`/`samo čitanje`) sa očekivanim stanjem. `now` je deo slučaja: ne koristi stvarni sat, inače
slučaj prestaje da bude isti. Vektori su zamrznuti i verzionisani sa paketom; novi slučaj dolazi uz novu verziju.

## Rotacija potpisnog ključa: šta potrošač proverava

Ključ se menja jednom godišnje ili na sumnju, a menja ga samo vlasnik. Potrošač ne odlučuje ništa: povuče skup ključeva
(`GET /v1/keys?since=`), prihvati ga kroz `acceptKeySet` i sačuva CEO prihvaćeni skup, zajedno sa njegovim `issued_at`.
Vektori su u `vectors/license-v1.json` (licence, `trusted_keys` u samom slučaju) i `vectors/keyset-v1.json` (lanac).

| Slučaj | Vektor | Očekuje |
|---|---|---|
| Stari ključ, licenca izdata u njegovom prozoru | `rotation_old_key_inside_window` | `VALID` |
| Novi ključ posle prelaska | `rotation_new_key_after_switch` | `VALID` |
| Povučen (retired) ključ, licenca posle njegovog kraja | `rotation_retired_key_after_window` | `unknown_key` |
| Novi ključ, licenca pre njegovog početka | `rotation_new_key_before_active_from` | `unknown_key` |
| Kompromitovan ključ uklonjen iz skupa | `rotation_compromised_key_removed` | `unknown_key` |
| Povučen ključ potpiše licencu unazad, rok do 90 dana | `rotation_retired_key_backdated_within_span_is_valid` | `VALID` (!) |
| Isto, rok preko 90 dana | `rotation_retired_key_backdated_over_span` | `bad_dates` |
| Ista licenca, ključ uklonjen iz skupa | `rotation_removed_key_backdated_is_refused` | `unknown_key` |
| Prelazak: stari ključ dobije kraj, novi otvoren | `accept_retiring_old_key` | prihvaćen |
| Drugi korak: novi ključ izbaci stari | `second_hop_removes_old_key` | prihvaćen |
| Uklonjen ključ pokuša da se vrati | `removed_key_cannot_sign_next`, `old_set_cannot_restore_removed_key` | `unknown_key` |

Dva pravila koja potrošač mora da zna. Povlačenje (`active_until`) nije opoziv: povučen (retired) ključ i dalje
prolazi za licence stavljene u njegov prozor, a `issued_at` i rokove piše onaj ko drži ključ. Jedino ih ograničava rok:
`grace_until` najviše 90 dana posle `issued_at`, pa unazad potpisana licenca može da važi do 90 dana (vektor
`..._within_span_is_valid`), a duža je `bad_dates`. Zato se kod sumnje na kompromitaciju ključ UKLANJA iz skupa:
uklonjen ključ se odbija (`unknown_key`), povučen ne. Uklanjanje važi tek kad potrošač prihvati skup bez tog ključa;
do tada ključ koji je procureo ostaje poveren. `unknown_key` posle rotacije znači "povuci skup i probaj još jednom",
ne "licenca je loša" (odeljak 4 isto važi za `expired_keyset`).

Test u svom repou: provuci slučajeve iz oba fajla (petlja iz prethodnog odeljka; za `keyset-v1.json` zovi
`acceptKeySet(c.signed, c.trusted, c.now ? new Date(c.now) : undefined)`) i proveri da tvoje skladište čuva ceo skup
sa `issued_at` i `expires_at`. Skladište koje pamti samo ključeve ne može da odbije stari skup (`stale_keyset`).

## Tolerancija lokalnog sata: koliko unazad prolazi

Brojevi iz koda (`src/evaluate.ts`): tolerancija `clockToleranceMs` je 600 000 ms (10 min), a watermark se pomera najviše
jednom na `WATERMARK_STEP_MS` = 3 600 000 ms (1 h). Pravilo je `now >= referenca - tolerancija`, a referenca je najveće od
`issued_at`, `maxIssuedAt`, `lastServerTime` i `highestNow`. Granica je uključiva: tačno 10 min unazad prolazi, 1 ms dalje
je `clock_rollback`.

Watermark zaostaje za satom za manje od 1 h (upis tek kad sat odmakne za 1 h). Zato sat koji radi stalno može da se vrati
najviše do `watermark - 10 min`, a to je do 70 min (tačno: 1 ms manje od 70 min) unazad od stvarnog očitavanja. Primer:
watermark je 12:00:00, sat je došao do 12:59:59.999 (nije upisan), vraćanje na 11:50:00 još prolazi, na 11:49:59.999 ne.
Ko vraća sat pre svakog upisa (svakih oko 69 min: 59 min 59 s do upisa, pa 10 min nazad) ne upiše watermark nikad.
Bez `highestNow` (nova instalacija, prazna memorija) referenca je `issued_at` licence, pa je prostor unazad samo
tolerancija od 10 min oko njega.

Šta ovo štiti: sat vraćen za više od 70 min, ponovno otvaranje isteklog perioda posle upisanog watermarka i cap na
`grace_until + 1 ms` (istek ne može da se poništi, ni kad je sat dalje od tolerancije). Šta ne štiti: vraćanje do 70 min
niti vraćanje koje se ponavlja pre svakog upisa; tamo istek može da kasni do oko 70 min.

Šta potrošač ne sme da obeća kupcu: "licenca se ne može produžiti pomeranjem sata", "tačan istek na sekundu" ni "sat
unazad se uvek hvata". Tačno je: istek se zadržava osim za pomeranja do 70 min, a tačni izvori vremena su server time,
novija licenca i `acceptTrustedTime`. Vektori: `clock_tolerance_inside_no_watermark`, `clock_tolerance_outside_no_watermark`,
`clock_tolerance_inside_watermark`, `clock_tolerance_outside_watermark` (uz postojeći `clock_rollback`).

## Upozorenje korisniku: GRACE i „uskoro ističe“

`evaluateLicense` vraća samo `VALID`, `GRACE`, `EXPIRED` ili `INVALID`. Za poruku u aplikaciji ("licenca ističe za 3 dana",
"u produženom roku ste, još 2 dana") koristi pomoćnu funkciju `licenseExpiryNotice(payload, now, opcije?)`. Ona je čista,
ništa ne čuva i ne menja odluku o pristupu: pristup i dalje određuje `state`.

| `code` | Kada | `msRemaining` |
| --- | --- | --- |
| `ok` | pre `valid_until`, dalje od praga | do `valid_until` |
| `expiring_soon` | pre `valid_until`, unutar praga (podrazumevano 7 dana) | do `valid_until` |
| `in_grace` | posle `valid_until`, dalje od praga (podrazumevano 24 h) | do `grace_until` |
| `grace_ending_soon` | posle `valid_until`, unutar praga | do `grace_until` |
| `expired` | posle `grace_until`, ili `suspended` / `cancelled` | 0 |

Pragovi se zadaju sa `expiringSoonMs` i `graceEndingSoonMs`. Granice su kao u SPEC 6: tačno `valid_until` je još
`expiring_soon`, tačno `grace_until` je još `grace_ending_soon`.

Zovi je tek posle evaluacije koja nije `INVALID`, sa `r.payload` i istim vremenom. Ako čuvaš memoriju, uzmi `highestNow` iz
memorije koju je vratila ista evaluacija (`r.memory.highestNow`), ne iz one pre nje, i prosledi veće od dva (sat i
watermark), kao pravilo 8, da pomeren sat ne vrati poruku unazad. Kod `INVALID` prikaži razlog, ne
poruku o roku.

## 6. Ne radi ovo

- Ne spajaj memoriju sa `max` svih polja. Veći stari `highestNow` preživi novu licencu i zaključa pošten korisnika dok
  ga stvarno vreme ne stigne (do `grace_until`).
- Ne drži memoriju samo u RAM-u (keš objekat, singleton servisa). Restart je briše i vraćanje sata opet radi.
- Ne čuvaj samo imenovana polja (`highestRevision`, `maxIssuedAt`, `lastServerTime`) u kolonama koje ne znaju
  `highestNow`: polje nestaje na prvom upisu. Dodaj ga u šemu (null za stare redove) i u spajanje.
- Ne zovi `evaluateLicense` bez upisa vraćene memorije (servis koji samo čita). To je ista rupa kao bez polja.
- Ne gutaj grešku upisa. Upis koji padne znači da je zaštita isključena do sledećeg uspešnog upisa: loguj, digni alarm
  posle ponavljanja, pa ponovi pri sledećoj evaluaciji; odluku o licenci ne menjaj zbog toga, ali ne javljaj "sve u redu".
- Ne čitaj, pa kasnije upisuj staru kopiju (load pa save): pregazićeš reviziju ili `maxIssuedAt` koji je evaluacija
  upravo upisala i stara aktivna licenca opet prolazi.
- Ne prosleđuj `acceptTrustedTime` lokalni sat ni vreme koje nije iz potpisanog, upravo proverenog odgovora.
- Ne izlazi iz kratkog procesa pre `await checker.flushMemory()`.
- Ne čekaj upis memorije pre odluke o `close`: adapter ga radi u pozadini (`storeTimeoutMs`, red najviše 8, zatim se
  odbacuje uz `onMemoryError`).
- Ne upisuj skup ključeva bez `expires_at` i ne tretiraj `expired_keyset` kao grešku licence ili kao razlog za
  `close`.
- Ne tumači `installation_revoked` kao suspendovanu ili otkazanu pretplatu, i ne čekaj potpisanu licencu uz njega:
  nje nema. Ne računaj heartbeat kao pokušaj oporavka od `clock_rollback`.
