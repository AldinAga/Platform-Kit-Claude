# @platform/onboarding

Uparivanje instalacije i koraci prvog pokretanja. Kod za uparivanje ima 8 znakova iz abecede bez `0`, `1`, `O`,
`I`, važi 10 minuta i jednokratan je; tu su i izdavanje i provera kredencijala (`mintCredential`, `hashCredential`,
`verifyCredential`) i memorijski `GrantStore`. Koraci prvog pokretanja su plan od `StepDefinition`-a.

| Ulaz | Šta |
| --- | --- |
| `@platform/onboarding` | bezbedan za pregledač: `./pairing` i `./steps` |
| `./pairing`, `./pairing/node` | kodovi i kredencijali; `node` deo koristi Node |
| `./pairing/conformance`, `./steps/conformance` | `runGrantStoreConformance`, `runStepConformance`: ugovorni testovi za vašu implementaciju |

Ugovor: `SPEC.md`. Test: `pnpm --filter @platform/onboarding test`. Izmene: `CHANGELOG.md`.
Proizvodi ga uzimaju kao vendorovani tarball (`docs/releasing.md`).
