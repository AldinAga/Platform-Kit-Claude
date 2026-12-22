# @platform/licensing

Potpisivanje i provera licenci (Ed25519), rotacija skupa ključeva, odluka o pristupu i potpisani zahtevi.
Format je opisan u [SPEC.md](./SPEC.md); implementacija i vektori u `vectors/` imaju prednost nad tekstom.

## Odluka: licenca nema `issuer` claim

Licenca ne nosi `issuer` (ko je izdao). Razdvajanje po proizvodu radimo ključevima: svaki proizvod
(POS, hotel, Admin Panel) pinuje svoj root skup ključeva, pa licenca potpisana ključem jednog proizvoda
ne prolazi proveru u drugom (`unknown_key`). Polje `product` je u potpisanom sadržaju, ali proveru
ključa radi `key_id`, ne `issuer`.

Razlog: `issuer` bi proveravao istu stvar koju već proverava ključ, a dodaje polje koje svaki
verifikator, u svakom jeziku, mora da prati i da ga vezuje za pin. Dva izvora istine (ključ i issuer)
se mogu razići; jedan ne može. Odluka orkestratora i vlasnika od 20.12.2026. Vraćamo se na nju ako
jedan ključ ikada bude potpisivao za više izdavalaca.

Za proizvode koji proveravaju licencu: vidi [CONSUMER-GUIDE.md](CONSUMER-GUIDE.md) (čuvanje memorije, `expired_keyset`, ugovorni test, šta ne raditi).

## Ugovorni test licence

`@platform/licensing/contract` izvozi `runLicenseContract({ describe, it })`. Test generiše svoje ključeve
i poziva samo javni API instalirane verzije paketa, pa proverava biblioteku koju proizvod stvarno koristi.
Pokriva: potpisana licenca, provera potpisa kroz lanac ključeva, moduli i limiti, istek, grace, hard lock,
safe mode, rotirani ključ i opozvani ključ.

```ts
// licensing-contract.test.ts (Vitest ili Jest)
import { describe, it } from 'vitest';
import { runLicenseContract } from '@platform/licensing/contract';

runLicenseContract({ describe, it });
```

Blok "local clock contract" (4 slučaja, od 0.9.2) proverava zaštitu od vraćanja sata. Bez opcija
proverava samo biblioteku. Proizvod ga vezuje za svoj stvarni put licence, pa pada ako ne čuva memoriju koju
`evaluateLicense` vrati (ni samo tri polja bez `highestNow`):

```ts
runLicenseContract({ describe, it }, {
  // učitaj sačuvanu memoriju, pozovi evaluateLicense, sačuvaj vraćenu memoriju (kad nije INVALID), vrati rezultat
  evaluate: ({ envelope, installationId, keySet, now }) => myLicenceEvaluate(envelope, installationId, keySet, now),
  // isprazni sačuvanu memoriju pre svakog slučaja
  reset: () => myStore.clearVerifierMemory(),
  // simuliraj restart procesa: odbaci sve u RAM-u (keš memorije), sledeći evaluate čita iz trajnog skladišta
  restart: () => myStore.dropCaches(),
});
```

`it` može da vrati Promise (async skladište). Posle svake evaluacije poziva se `restart`, pa proizvod koji memoriju drži samo u
RAM-u pada. Slučaj oporavka traži da novija potpisana licenca ukine watermark ostavljen pogrešnim satom: skladište koje
spaja po većoj vrednosti (`max`) taj slučaj ne prolazi, jer mu `highestNow` ostaje visok.

### Primer za potrošače

Ceo primer ispod izvršava se u testu paketa (`test/consumer-example.test.ts`) protiv pravog ugovora, a isti test proverava
da je README identičan kodu, pa ne može da zastari. Zameni `db` svojim skladištem; `evaluate`, `reset` i `restart` rade ovo:

- `evaluate`: tvoj stvarni put licence. Učitaj memoriju iz trajnog skladišta, pozovi `evaluateLicense`, kad rezultat nije
  `INVALID` sačuvaj vraćenu memoriju, vrati rezultat. Ne šalji ručno napravljenu memoriju.
- `reset`: isprazni sačuvanu memoriju (i svaki RAM keš) pre svakog slučaja.
- `restart`: odbaci sve što proces drži u RAM-u; sledeći `evaluate` čita iz skladišta. Poziva se posle svake evaluacije.

Pre ovoga ugovor se uvozi kao u prvom primeru (`runLicenseContract` iz `@platform/licensing/contract`, tipovi i
`evaluateLicense` iz `@platform/licensing`).

```ts
// Stand-in for the product's database: the memory is one JSON column.
const db = { memory: null as string | null };
const stored = (): VerifierMemory => (db.memory ? (JSON.parse(db.memory) as VerifierMemory) : { ...EMPTY_MEMORY });
const later = (a?: string | null, b?: string | null) => (a && b ? (Date.parse(a) >= Date.parse(b) ? a : b) : (a ?? b ?? null));

// The copy with the newer maxIssuedAt owns highestNow, so a newer licence ends a watermark left by a wrong clock.
// Merging every field by the larger value would keep the old watermark and lock an honest user.
function mergeMemory(a: VerifierMemory, b: VerifierMemory): VerifierMemory {
  const [x, y] = [Date.parse(a.maxIssuedAt ?? '') || 0, Date.parse(b.maxIssuedAt ?? '') || 0];
  return {
    highestRevision: Math.max(a.highestRevision, b.highestRevision),
    maxIssuedAt: later(a.maxIssuedAt, b.maxIssuedAt),
    lastServerTime: later(a.lastServerTime, b.lastServerTime),
    highestNow: x === y ? later(a.highestNow, b.highestNow) : (x > y ? a : b).highestNow ?? null,
  };
}

class LicenceService {
  private cache: VerifierMemory | null = null; // RAM is only a cache; the database is the truth

  async evaluate(envelope: unknown, installationId: string, keySet: KeySet, now: Date) {
    const memory = (this.cache ??= stored());
    const result = evaluateLicense({ envelope, installationId, keySet, memory, now });
    if (result.state !== 'INVALID') {
      // In production the read of stored() and this write share ONE transaction.
      this.cache = mergeMemory(stored(), result.memory);
      db.memory = JSON.stringify(this.cache);
    }
    return result;
  }
}

let service = new LicenceService();

export function registerClockContract(t: LicenseContractTestApi): void {
  runLicenseContract(t, {
    // The product's real path: load the memory, evaluateLicense, store what it returns, return the result.
    evaluate: ({ envelope, installationId, keySet, now }) => service.evaluate(envelope, installationId, keySet, now),
    // Empty database before each case.
    reset: () => {
      db.memory = null;
      service = new LicenceService();
    },
    // A process restart: drop every RAM copy; the next evaluate reads the database.
    restart: () => {
      service = new LicenceService();
    },
  });
}
```

Od 0.5.0 test ima i treći blok, "signed licence check contract" (18 slučajeva), za potpisani odgovor
`POST /v1/licenses/check` iz Admin Panel `docs/contracts/signed-license-check.md`.

Test koristi `node:assert`, pa je samo za Node. Ne proverava proizvodovo pinovanje root skupa ni njegovu
konfiguraciju; to ostaje test proizvoda.

### Mutacije koje test hvata

Svaka izmena izvornog koda ispod je probana posebno; ugovorni test je na svakoj pao (poslednja kolona je broj palih slučajeva).
Test sa neizmenjenim kodom prolazi (43 slučaja).

| Uklonjena ili pokvarena provera | Gde | Pali slučajevi |
| --- | --- | --- |
| provera potpisa licence | `evaluate.ts` | 2 |
| prestanak važenja ključa (`active_until`) | `keyset.ts` `findKey` | 1 |
| početak važenja ključa (`active_from`) | `keyset.ts` `findKey` | 1 |
| vezivanje za instalaciju | `evaluate.ts` | 1 |
| zaštita od vraćanja revizije | `evaluate.ts` | 1 |
| zaštita od vraćanja sata | `evaluate.ts` | 1 |
| najduži rok licence (span) | `evaluate.ts` | 1 |
| `valid_until` ignorisan (uvek VALID) | `evaluate.ts` | 4 |
| `grace_until` ignorisan (nikad EXPIRED) | `evaluate.ts` | 3 |
| suspended/cancelled ne ističu licencu | `evaluate.ts` | 1 |
| provera kupljenog modula | `resolver.ts` | 2 |
| hard lock | `resolver.ts` | 1 |
| safe mode dozvoljava sve akcije | `resolver.ts` | 1 |
| ugašen ključ može da potpiše sledeći skup | `keyset.ts` `acceptKeySet` | 1 |
| zaštita od starijeg skupa ključeva | `keyset.ts` `acceptKeySet` | 1 |
| provera potpisa skupa ključeva | `keyset.ts` `acceptKeySet` | 1 |
| prihvaćeni skup spaja umesto da zameni (nema opoziva) | `keyset.ts` `acceptKeySet` | 3 |

#### Mutacije u `license-check.ts` (pali slučajevi po vrsti testa)

| Uklonjena ili pokvarena provera | ugovor | vektori | unit |
| --- | --- | --- | --- |
| potpis odgovora nije proveren | 2 | 4 | 0 |
| ključ se traži po `now`, ne po `issued_at` | 1 | 3 | 1 |
| vezivanje za proizvod | 1 | 3 | 0 |
| vezivanje za klijenta | 1 | 3 | 0 |
| vezivanje za instalaciju | 1 | 5 | 0 |
| vezivanje za nonce | 1 | 4 | 0 |
| `not_yet_valid` uklonjen | 2 | 3 | 0 |
| istek uklonjen | 2 | 4 | 0 |
| granica isteka za jedan | 2 | 4 | 0 |
| skew pozivaoca ignorisan (istek) | 1 | 3 | 0 |
| skew pozivaoca ignorisan (izdavanje) | 1 | 2 | 0 |
| nepostojeći `signed` ne odbija se | 1 | 2 | 1 |
| format ili tip omotnice ne proveravaju se | 1 | 2 | 0 |
| `type` payload-a ne proverava se | 0 | 3 | 1 |
| rok duži od 10 minuta | 1 | 2 | 1 |
| `expires_at` jednak `issued_at` | 0 | 2 | 0 |
| status pretplate van dozvoljenih | 0 | 2 | 0 |
| nonce zahteva nije obavezan | 1 | 0 | 1 |
| nevažeći `now` ne baca grešku | 1 | 0 | 1 |
| nevažeći `skewMs` ne baca grešku | 1 | 0 | 1 |
| `skewMs` veći od 5 minuta | 1 | 0 | 1 |
| pravilo: aktivan bez statusa | 1 | 2 | 0 |
| pravilo: ne-aktivan sa statusom | 1 | 2 | 0 |
| pravilo: ne-aktivan sa modulima | 1 | 2 | 1 |
| pravilo: ne-aktivan sa limitima | 1 | 2 | 0 |
| pravilo: datumi među poljima | 1 | 3 | 0 |
| pravilo: `error_code` | 1 | 3 | 0 |
| nepoznat `result` prihvaćen | 1 | 2 | 1 |
| potpisnik ne kopira payload pre validacije | 0 | 0 | 2 |
| payload se ne kopira (deli referencu) | 0 | 0 | 1 |
| `key_id` ili `signature` se čitaju dvaput | 0 | 0 | 1 |
| `now` se čita preko `getTime` objekta | 0 | 0 | 1 |

Nula u koloni znači da tu vrstu testa mutacija ne hvata; svaka mutacija pada u bar jednoj koloni.

### Potpisana provera licence (od 0.5.0)

Hub i gateway ne pišu sopstvenu verifikaciju. **`ok: true` ne znači licencirano**: znači da je odgovor pravi, svež i o ovom zahtevu. Pozivalac mora da proveri `payload.result === 'active'` pre nego što dodeli bilo koji modul. `verifySignedLicenseCheck({ signed, keySet, expected: { product, clientId, installationId?, nonce }, now })` vraća `{ ok: true, payload }` ili `{ ok: false, reason }`. Razlozi: `missing_signed`, `bad_format`, `unknown_key`, `expired_keyset`, `bad_signature`, `wrong_product`, `wrong_client`, `wrong_installation`, `wrong_nonce`, `not_yet_valid`, `expired`. Pri `unknown_key` posle rotacije: povuci `GET /v1/keys`, prihvati sa `acceptKeySet` i pozovi još jednom. Isto važi za `expired_keyset`: poverenom skupu je istekao opcioni `expires_at` (isključivo, proverava se pre traženja ključa), pa treba povući noviji skup. Skup koji čuvaš mora da se sačuva ceo, sa `expires_at` (`KeyStore.save`), inače posle restarta istek nestaje. Uvođenje: skup sa `expires_at` objavi tek kad svi potrošači pređu na verziju koja ga primenjuje; starija verzija polje preskače i ne proverava istek. Moduli, limiti, rezultat i datumi se uzimaju samo iz `payload`. `nonce` je obavezan, a nevažeći `now` (npr. `new Date(NaN)`) ili `skewMs` koji nije ceo broj od 0 do 5 minuta (`MAX_CLOCK_SKEW_MS`) bacaju `TypeError` umesto da isključe proveru vremena. Povratni `payload` je privatna kopija onoga što je proveravano. Potpisnik i verifikator primenjuju ista pravila među poljima (npr. `suspended` ne sme da nosi module). Admin Panel potpisuje sa `signLicenseCheck(payload, signer)`, koja odbija odgovor koji bi hub odbacio (rok duži od 10 minuta, nepoznat rezultat). Slučaj "licenca ili skup ključeva kao provera" u ugovornom testu ne izoluje proveru `type` (padne i zbog drugih polja); nju izoluje samo vektor `bad_format_payload_is_a_licence_type`. Zamrznuti vektori su u `vectors/license-check-v1.json` (63 slučaja; slučaj može da nosi sopstveni `trusted_keys`).

## Provera licence kod Centralnog admina (od 0.6.0)

Transport ostaje vaš (auth, TLS, timeout, parsiranje JSON-a u vašem realmu); paket radi nonce, verifikaciju i ishod.

```ts
const out = await checkLicense({
  product: 'hotel', clientId, installationId,
  keySet: trusted,                       // trenutno poverenje
  request: (body) => postJson('/v1/licenses/check', body),
  fetchKeys: (since) => getJson(`/v1/keys?since=${encodeURIComponent(since)}`),   // za rotaciju ključeva
});
// out.state: 'active' | 'inactive' | 'outage' | 'rejected'
```

Module i limite uzimati samo iz `out.payload` kad je `state === 'active'`. `outage` i `rejected` ne znače
ni da licenca važi ni da ne važi: zadržati poslednje poznato stanje. `request` mora da baci grešku na svaki ne-2xx odgovor, sa klasom statusa
(401/403 alarm, 429 čekanje, 5xx ispad); inače se telo greške čita kao `rejected: missing_signed`. Loša konfiguracija (`skewMs`, `now`,
prazan `product`) baca `TypeError` pre zahteva. Lanac ključeva ide samo napred kroz `acceptKeySet`, pa `fetchKeys` ne može da zameni koren.
`out.keySet` sačuvati samo ako mu je `issued_at` noviji od sačuvanog (konkurentni pozivi).
Testovi simuliraju Centralni admin po `docs/contracts/signed-license-check.md` (ne žive snimke odgovora).

## Adapter (od 0.7.0)

`@platform/licensing/adapter` spaja proveru, lanac ključeva i čuvanje u jednu celinu; proizvod daje samo `transport`
(jedan HTTP zahtev, vraća `{ status, text, retryAfter }`) i `KeyStore` (`load`/`save`).

```ts
const checker = createLicenceChecker({ transport, keyStore, product: 'hotel', clientId });
try {
  const { decision } = await checker.check();   // { action: 'grant' | 'close' | 'hold', alarm }
} catch (e) {
  const decision = checker.decideError(e);      // uvek 'hold' (+ decision.cause); alarm za LicenceRefusal i posle 3 uzastopna ispada; slobodni decideError nema brojač
}
```

`close` samo za proveren odgovor da licenca nije aktivna; ispad i odgovor kome se ne veruje samo zadržavaju stanje.
Store koji pukne ili visi (storeTimeoutMs, 15 s) daje `LicenceUnavailable` (hold). Odluka se računa pre čuvanja ključeva; `check()` čeka čuvanje najviše jedan timeout, pa najgore vreme do odluke je učitavanje + čuvanje = 2 × timeout plus transport (sa `storeTimeoutMs: null` bez te garancije). `cause` nosi samo name, message i code. Deljeni store mora imati compare-and-save u `save`. Retry-After 0 ili prošli datum daje `null` (proizvod koristi svoj podrazumevani razmak).

Šta `close` znači (odmah ili posle grace perioda) ostaje stvar proizvoda. Ugovor: `docs/plans/2026-12-22-licence-adapter-spec.md`.

