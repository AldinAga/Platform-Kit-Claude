# @platform/legal-ids-rs

Provere srpskih identifikatora, kao čiste funkcije bez zavisnosti: `isValidPib` (ISO 7064 MOD 11,10), `isValidJmbg` i
`jmbgFault` ('date' ili 'check_digit'), `isValidMb` (samo dužina 8), `isValidBankAccount` (samo oblik `NNN-N…-NN`),
`maskJmbg`. Prešlo iz Hotelskog sistema (`legal-ids.ts`) zajedno sa test vektorima.

```ts
import { isValidPib, isValidJmbg } from '@platform/legal-ids-rs';
isValidPib('100002887'); // true
```

Šta se NE proverava: kontrolna cifra matičnog broja (algoritam nije potvrđen na stvarnim brojevima) i kontrolne cifre
tekućeg računa. Proizvod ne sme da tvrdi da su ti brojevi „ispravni“ nego samo „u dozvoljenom obliku“.
Ulaz koji nije string daje `false` (a `maskJmbg` baca `TypeError` za sve što nije 13 cifara). Razmaci i crtice se ne
skidaju: pozivalac normalizuje unos pre provere.

Vektori su deo paketa: `@platform/legal-ids-rs/vectors/legal-ids-v1.json` (generiše ih `scripts/generate-vectors.mjs`
iz formula napisanih drugačije nego kod, plus stvarni javni PIB-ovi). Proizvod može da ih pusti kroz svoj kod.
Test: `pnpm --filter @platform/legal-ids-rs test`. Proizvodi ga uzimaju kao vendorovani tarball (`docs/releasing.md`).
