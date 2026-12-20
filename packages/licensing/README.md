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

Test koristi `node:assert`, pa je samo za Node. Ne proverava proizvodovo pinovanje root skupa ni njegovu
konfiguraciju; to ostaje test proizvoda.

### Mutacije koje test hvata

Svaka izmena izvornog koda ispod je probana posebno; ugovorni test je na svakoj pao (poslednja kolona je broj palih slučajeva).
Test sa neizmenjenim kodom prolazi (25 slučajeva).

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

