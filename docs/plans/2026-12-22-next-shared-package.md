# Next shared package: proposal (no code until approved)

Date: 2026-12-22. Source: a read-only scan of POS, Hotelski sistem and Admin Panel (grep and file reads; most near-copies were not diffed line by line).

## What the products duplicate today

| Code | Where | Copies | Note |
| --- | --- | --- | --- |
| RSD formatting by hand (`1.234,56`) | POS (admin-web, cloud-api, owner-mobile), hotel-web, admin-web | 5 to 6 | Same output. Currency symbol differs: POS prints "din." (through vendored money), hotel and Admin Panel print "RSD". Null handling and `trunc` vs `round` differ. |
| Parsing operator input into minor units | hotel-web (`parseRsd`, returns null), admin-web (`toMinor`, throws, rejects ambiguous `12.345`) | 2 | Admin Panel is the stricter one. |
| PIB, JMBG, MB, bank account checks | hotel-api and hotel-web `legal-ids.ts` | 2, near byte-identical | The web header already says a shared package needs owner approval. POS and Admin Panel keep PIB as a free string. |
| Email regex | about 10 inline places in the three repos | 10+ | Only hotel's `requireEmail` caps the length (254). |
| Serbian date format | hotel-web, admin-web, POS owner-mobile, `ui-*` | 4 | Four outputs for one date: `3.11.2026`, `03.11.2026`, `12.10.2026.`, and `hr-HR` (Croatian locale) in POS `ui-*`. |
| Plural and quantity helpers | hotel-web, admin-web, owner-mobile | 3 to 4 | Different noun sets. |
| Payment method labels (Gotovina, Kartica) | POS, hotel-web, admin-web | 3 | Two words, inline in POS. |
| DomainError and input validators | hotel-api, admin-api | 2, same design | About 170 and 210 lines, differ in `details` and extra helpers. |
| TOTP (RFC 6238) | hotel-api, admin-api | 2, near-copies | About 90 lines each. |
| VAT | POS adds tax on top (`round(net x bps / 10000)`), hotel extracts it from a gross price (`round(sum x rate / (10000 + rate))`) | 2 different methods | Not a copy: two models. |

Not found anywhere: a tourist tax calculation (only a label), shared i18n catalogs, phone or IBAN validators, Cyrillic text.

## Proposal

Order by value and by risk.

1. `@platform/format-rs` (pure functions, no dependency except `@platform/money`).
   - `formatRsd(minor, { symbol: 'din.' | 'RSD' })`, one explicit symbol option, null handling decided once.
   - `parseRsdInput(text)`: Admin Panel's strict rules, returns a result object, no throwing; the Serbian messages as codes plus text.
   - `formatDate`, `formatDateTime`, `formatDay` in `Europe/Belgrade`, one output pattern.
   - `pluralSr(n, forms)` (1, 2 to 4, 5 and more) and `formatQuantity`.
   - Payment method labels as a map with an explicit fallback.
2. `@platform/legal-ids-rs`: PIB, JMBG, MB, bank account number, `maskJmbg`; move the hotel files as they are, add the vectors that exist in hotel's tests. The MB rule (length only) stays marked unconfirmed until the owner confirms it.
3. `@platform/tax` (after a decision, see below): `vatInclusive(sums by rate)` and `vatExclusive(net, bps)` on top of `mulDivRound` from money 0.3.0, one rounding rule (half away from zero), and a table of the Serbian standard rates (20 %, 10 %) as data with a valid-from date.

Left alone for now: DomainError and TOTP (server-side, two copies, low drift risk; revisit when a third product needs them), idempotency and Turnstile (not diffed), licence signing (already `@platform/licensing`).

## Decisions needed from the owner

- Symbol: "din." or "RSD" on screens and receipts? The package takes it as an option, but each product needs one answer.
- Date pattern for the screens (`03.11.2026.` with a trailing dot is the Serbian official form).
- Tax: two models (POS adds, hotel extracts). Keep both as two functions, or move POS to tax-inclusive prices. A fiscal receipt must match the PFR device, so any change needs a comparison against the device before release.
- Whether `format-rs` and `legal-ids-rs` may become new kit packages (new vendor tarballs in each product), or live inside `@platform/money` and a new `@platform/validators`.

## Rollout rule

Each package ships with conformance vectors (inputs and expected strings) in the package, a CHANGELOG with the behaviour that changes per product, and a `releases.json` entry. A product moves in its own PR after checking its golden files; the kit does not touch product repos.

## Risks

- A formatter change alters printed receipts and exports; golden files in each product will differ (symbol, date dots).
- Merging the two VAT models in one function would change one product's rounding: not proposed.
- Untested here: how the near-copies differ line by line, and POS Android screens with inline Serbian text.
