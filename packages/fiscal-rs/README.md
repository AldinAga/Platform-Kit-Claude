# @platform/fiscal-rs

Srpska fiskalizacija preko PFR/ESIR uređaja: pravi zahtev za račun iz sačuvanog dokumenta, šalje ga lokalnom
HTTP JSON API-ju uređaja i odgovor pretvara u rezultat ili `FiscalProviderError`. Tu su i konverzija iznosa,
provere ulaza, kodek sačuvanog payload-a i pravila ponavljanja. Bez zavisnosti, bez čitanja okruženja i bez logova.

| Ulaz | Šta |
| --- | --- |
| `@platform/fiscal-rs` | tipovi, `buildInvoiceRequest`, greške, `retryDecision`, `newRequestId` |
| `@platform/fiscal-rs/pfr` | `PfrHttpProvider` (pravi uređaj) |
| `@platform/fiscal-rs/mock` | `MockFiscalProvider` za testove |
| `@platform/fiscal-rs/vectors/pfr-v1.json` | zamrznuti vektori, snimljeni iz starog POS koda |

Ugovor: `SPEC.md`. Test: `pnpm --filter @platform/fiscal-rs test`. Izmene: `CHANGELOG.md`.
Proizvodi ga uzimaju kao vendorovani tarball (`docs/releasing.md`).
