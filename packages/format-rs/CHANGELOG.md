# Changelog

## 0.1.0

First release: `formatRsd` (explicit `din.` or `RSD`), `parseRsdInput`, `formatDate`, `formatDateTime`, `pluralForm`, `plural`, `paymentLabel`, and `vectors/format-v1.json`.

Before the first tag (hardening of the above, nothing was released between): date strings need `Z` or an offset, `null` and years outside 1900-2999 are refused, the Intl formatter is built on first use, amount input refuses leading zeros (`0.500`, `007`) and takes only a space or NBSP before the symbol, payment labels cover the hotel keys (`transfer`, `card_link`, `ips_qr`, `advance`, `company_account`) and the POS keys (`cash`, `card`, `voucher`, `bank_transfer`, `online`, `other`).
