# Platform Kit: audit potrošača (20.12.2026)

Samo čitanje; ni jedan drugi repo nije menjan.

## 1. Dostupnost paketa CI-ju i verzije

| Repo | CI runner | Kako dobija `@platform/*` | licensing | money | onboarding | fiscal-rs |
| ---- | --------- | ------------------------- | --------- | ----- | ---------- | --------- |
| Platform Kit | `[self-hosted, nas]` | izvor | 0.3.0 | 0.2.1 | 0.1.0 | 0.1.2 |
| Admin Panel | `[self-hosted, nas]` | Verdaccio `192.168.1.199:4873` | 0.3.0 | | | |
| Hotelski sistem | `[self-hosted, nas]` | Verdaccio, bez vendor tarballa | 0.3.0 | 0.2.1 | | |
| Ugostiteljski POS | `ubuntu-latest` | tarballi u `vendor/platform/` kroz `pnpm.overrides` | 0.3.0 | 0.2.1 | 0.1.0 | **0.1.1** |

Nalazi:

1. Verdaccio nije vidljiv GitHub-hostovanim runnerima (LAN adresa). Admin Panel i Hotel rade samo zato što su na NAS runneru; POS je jedini na `ubuntu-latest` i zato vendoruje tarballe. Svaki novi potrošač na GitHub-hostovanom runneru mora isto, ili preći na NAS runner.
2. **Razlika:** POS `apps/pos-web` i `apps/site-gateway` traže `@platform/fiscal-rs` 0.1.2, ali `pnpm.overrides` u korenu POS-a tera tarball 0.1.1. Override pobeđuje, pa POS stvarno koristi 0.1.1 bez popravke trimovanja `baseUrl` iz 0.1.2. Popravka je u POS-u: `npm pack @platform/fiscal-rs@0.1.2` u `vendor/platform/` i izmena putanje u override-u (i brisanje 0.1.1 tarballa).
3. Hotel (tvrdnja o vendor tarballima ne važi): u repou nema `vendor/` ni `.tgz`; `.npmrc` pokazuje na Verdaccio.

## 2. CVE overrides

- Samo POS ima `pnpm.auditConfig.ignoreCves` (74 stavke) i velik `pnpm.overrides` blok. Admin Panel i Hotel nemaju ni jedno ni drugo.
- Kit nema runtime zavisnosti; izlaže se samo kroz dev lanac (`vitest ^2`, `tsup`, `typescript`). `pnpm audit` u kitu: 2 low, 10 moderate, 2 high, 4 critical, sve u `vite`, `esbuild`, `vitest`, `@vitest/mocker`, `tinypool` (dev only, ne ulaze u objavljene pakete).
- Preklapanje sa POS ignore listom (isti CVE-ovi, dolaze iz istog vitest lanca): `CVE-2026-104848`, `CVE-2026-104849` (tinypool), `CVE-2026-112942`, `-112943`, `-112944`, `-112945`, `-112946` (vite), `CVE-2026-112949` (@vitest/mocker). Nisu u POS listi, a kit ih ima: `CVE-2026-47429` (vitest critical), `CVE-2026-140097` (vite critical), `CVE-2026-140009` (ws, POS ga već rešava override-om `ws>=8.23.0`), `CVE-2026-39365`, `-53632`, `-53571`, `-84373`.
- Predlog usklađivanja (kit): podići `vitest` na `>=3.2.6` u sva četiri paketa (leči vitest, tinypool, mocker i povlači `vite>=6.4.6`), pa ponovo `pnpm audit`. 3.2.x je najmanji skok; 4.x nije potreban. Zasebna izmena, jer dira lockfile svih paketa.
- Predlog usklađivanja (potrošači): kad kit ode na vitest 3.2.6+, iz POS `ignoreCves` skinuti stavke koje potiču samo iz kitovog dev lanca nakon provere da ih POS-ov sopstveni vitest ne vuče. Admin/Hotel: dodati audit korak sa istim pragom kao POS, ako vlasnik to želi.

## 3. Nova verzija kita za pin popravku?

Ne. Koreni set ključeva (`issued_at` + `keys`) kit samo prima kao ulaz (`acceptKeySet`, `findKey`, SPEC odeljak 5); pin živi u proizvodu (`HOTEL_ROOT_KEYSET`, POS konfiguracija). Rotacija znači novi izlaz `GET /v1/keys` u konfiguraciji proizvoda, a ne novu verziju `@platform/licensing`. Hotel već ima popravku u svom kodu. POS (#144, čet 3) radi isto na svojoj strani; verziju kita (licensing 0.3.0) ne treba dizati.

## Šta nije proveravano

CVE-ovi POS-a nisu pojedinačno mapirani na pakete osim gore navedenih preklapanja. Stanje `main` grana tuđih repoa uzeto je iz lokalnih checkout-a (POS `master`, Hotel `master`, Admin Panel grana `phase-2-pos-child`), ne sa GitHub-a.
