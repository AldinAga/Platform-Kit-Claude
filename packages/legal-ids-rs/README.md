# @platform/legal-ids-rs

Provere srpskih identifikatora, kao čiste funkcije bez zavisnosti:

- `isValidPib`: ISO 7064 MOD 11,10.
- `isValidJmbg` i `jmbgFault` ('format', 'date' ili 'check_digit'; `null` kad je ispravan).
- `isValidBankAccount`: oblik i kontrolni broj (ISO 7064 MOD 97-10 po NBS: kontrola = 98 − ((prvih 16 cifara × 100) mod 97), broj računa dopunjen nulama do 13 cifara). Ispravan oblik i kontrola ne dokazuju da račun postoji. `hasBankAccountShape` proverava samo oblik. `bankAccountDigits` i `formatBankAccount` vraćaju crtice: `160-1-73` → `160-0000000000001-73`.
- `hasMbShape`: matični broj, SAMO dužina 8. Kontrolna cifra matičnog broja nije potvrđena na stvarnim brojevima, pa proizvod ne sme da tvrdi da je broj „ispravan“.
- `maskJmbg`: BACA `TypeError` ako ulaz nije 13 cifara (kratka vrednost se nikad ne prepisuje cela); pozivalac mora da uhvati grešku ili da prvo proveri `isValidJmbg`.

Prešlo iz Hotelskog sistema (`legal-ids.ts`) zajedno sa test vektorima.

JMBG: ostatak 1 (kontrolna cifra 10) se prihvata kao 0, kao u većini objavljenih validatora; jedan izvor tvrdi da se takav broj
ne izdaje. Nepotvrđeno pravilo, prihvatanje može da propusti samo neizdat broj, nikad da odbije stvaran.

```ts
import { isValidPib, isValidJmbg } from '@platform/legal-ids-rs';
isValidPib('100002887'); // true
```

Ulaz koji nije string daje `false` (a `maskJmbg` baca `TypeError` za sve što nije 13 cifara). Razmaci i crtice se ne
skidaju: pozivalac normalizuje unos pre provere.

Vektori su deo paketa: `@platform/legal-ids-rs/vectors/legal-ids-v1.json` (generiše ih `scripts/generate-vectors.mjs`
iz formula napisanih drugačije nego kod, plus stvarni javni PIB-ovi). Proizvod može da ih pusti kroz svoj kod.
Test: `pnpm --filter @platform/legal-ids-rs test`. Proizvodi ga uzimaju kao vendorovani tarball (`docs/releasing.md`).
