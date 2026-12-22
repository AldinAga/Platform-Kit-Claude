# @platform/format-rs

Formatiranje za srpski: iznosi u dinarima, strogi unos iznosa, datum, množina, nazivi načina plaćanja. Bez zavisnosti, bez `Intl` za iznose.

- `formatRsd(minor, { symbol })`: `minor` je ceo broj para (kao u `@platform/money`). Simbol je OBAVEZAN i samo `'din.'` ili `'RSD'`, bez podrazumevanog. Pravilo: ekrani (meni, kasa, izveštaji) `'din.'`; fiskalni dokumenti, fakture i izvozi `'RSD'`. Izlaz `1.234,50 din.` sa nerazdvojivim razmakom (U+00A0) pre simbola.
- `parseRsdInput(text)`: ceo broj para ili `null`. Tačka je samo separator hiljada (`1.234`, ne `1234.50`), zarez decimalni (najviše 2), opcioni `din.`/`din`/`RSD` na kraju. Sve dvosmisleno je `null`.
- `formatDate(d)` `03.11.2026.` i `formatDateTime(d)` `03.11.2026. 14:05`: trenutak se čita u `Europe/Belgrade`, 24-časovni sat. Prima `Date`, epoch ms ili ISO string SA zonom (`Z` ili `+01:00`); string bez zone, `null` i godine van 1900–2999 bacaju grešku (bez zone bi rezultat zavisio od računara).
- `pluralForm(n)` i `plural(n, [jedan, nekoliko, ostalo])`: 1, 21, 101 (ne 11); 2–4, 22–24 (ne 12–14).
- `paymentLabel(method)`: ključevi i nazivi koje proizvodi već koriste (hotel-web `business.ts`, POS `seed.ts`): `cash` Gotovina, `card` Kartica, `voucher` Vaučer, `transfer` Virman, `card_link` Link za plaćanje, `ips_qr` IPS QR, `advance` Avans, `company_account` Na račun firme. Nepoznat ključ daje `null` (proizvod prikazuje sirov ključ, kao do sada).

Vektori: `@platform/format-rs/vectors/format-v1.json` (generiše ih `scripts/generate-vectors.mjs` kodom drugačijim od izvornog: iznosi preko BigInt, beogradsko vreme po EU pravilu letnjeg računanja). Datum zavisi od ICU podataka za `Europe/Belgrade` u runtime-u (Node ≥ 20 ih ima). Ne radi PDV (čeka odluku računovođe i PFR proveru).
