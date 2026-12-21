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
| potpis odgovora provere nije proveren | `license-check.ts` | 6 |
| ključ se traži po `now`, ne po `issued_at` | `license-check.ts` | 4 |
| vezivanje za proizvod / klijenta / instalaciju / nonce | `license-check.ts` | 4 / 4 / 6 / 5 |
| istek odgovora ili njegova granica uklonjeni | `license-check.ts` | 6 |
| skew koji zadaje pozivalac se ignoriše (istek / izdavanje) | `license-check.ts` | 4 / 3 |
| nepostojeći `signed` ne odbija se | `license-check.ts` | 3 |
| nonce zahteva nije obavezan | `license-check.ts` | 1 |
| nevažeći `now` ili `skewMs` ne baca grešku | `license-check.ts` | 1 / 1 |
| `skewMs` veći od 5 minuta se prihvata | `license-check.ts` | 2 |
| pravila među poljima (status, moduli, limiti, datumi, `error_code`) i nepoznat `result` | `license-check.ts` | 2 do 4 svako (ugovor: 1 slučaj sa 10 kontradikcija, ostalo vektori) |
| tip, format, rok trajanja, `expires_at` pre ili jednak `issued_at` | `license-check.ts` | 2 do 3 (uglavnom vektori) |

### Potpisana provera licence (od 0.5.0)

Hub i gateway ne pišu sopstvenu verifikaciju. **`ok: true` ne znači licencirano**: znači da je odgovor pravi, svež i o ovom zahtevu. Pozivalac mora da proveri `payload.result === 'active'` pre nego što dodeli bilo koji modul. `verifySignedLicenseCheck({ signed, keySet, expected: { product, clientId, installationId?, nonce }, now })` vraća `{ ok: true, payload }` ili `{ ok: false, reason }`. Razlozi: `missing_signed`, `bad_format`, `unknown_key`, `bad_signature`, `wrong_product`, `wrong_client`, `wrong_installation`, `wrong_nonce`, `not_yet_valid`, `expired`. Pri `unknown_key` posle rotacije: povuci `GET /v1/keys`, prihvati sa `acceptKeySet` i pozovi još jednom. Moduli, limiti, rezultat i datumi se uzimaju samo iz `payload`. `nonce` je obavezan, a nevažeći `now` (npr. `new Date(NaN)`) ili `skewMs` koji nije ceo broj od 0 do 5 minuta (`MAX_CLOCK_SKEW_MS`) bacaju `TypeError` umesto da isključe proveru vremena. Povratni `payload` je privatna kopija onoga što je proveravano. Potpisnik i verifikator primenjuju ista pravila među poljima (npr. `suspended` ne sme da nosi module). Admin Panel potpisuje sa `signLicenseCheck(payload, signer)`, koja odbija odgovor koji bi hub odbacio (rok duži od 10 minuta, nepoznat rezultat). Slučaj "licenca ili skup ključeva kao provera" u ugovornom testu ne izoluje proveru `type` (padne i zbog drugih polja); nju izoluje samo vektor `bad_format_payload_is_a_licence_type`. Zamrznuti vektori su u `vectors/license-check-v1.json` (58 slučajeva).
