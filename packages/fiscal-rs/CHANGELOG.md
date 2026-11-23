# Changelog

## 0.1.1

Changed (behaviour):

- A base URL ending in `/` no longer gives `//api/invoices`: trailing slashes are removed. A base
  URL of only slashes counts as missing (`PROFILE_INCOMPLETE`, nothing is sent).
- A 2xx answer without a non-blank string `invoiceNumber` is no longer returned as a success. It
  throws a non-retryable `FiscalProviderError` with `errorCode` `INVALID_RESPONSE_BODY` and
  `httpStatus` set to the 2xx status. The device may have signed, so the caller must not resend
  blindly.
- A 2xx body that is not a JSON object (`null`, `5`, `[]`, a string) takes the same path. A body
  of `null` used to escape as a plain `TypeError`.

Other:

- `CHANGELOG.md` is now shipped in the package `files`.
- `vectors/pfr-v1.json` is unchanged (SHA-256 `58a2710c…6650`): none of its entries exercises these
  paths.

## 0.1.0

- First release. The product-independent part of the POS gateway's Serbian PFR/ESIR
  fiscalization, moved without a change in behaviour. See SPEC sections 1 to 11.
- Not production-certified. The code has never run against a Poreska uprava sandbox or a
  certified L-PFR/V-PFR device. SPEC section 1 quotes the POS design document.
- Root entry (browser-safe): the wire types and constants, `FiscalProviderError` (its `errorCode`
  is `string | number`, because a device may send a number) with a brand
  and `isFiscalProviderError` (use it, not `instanceof`, across CommonJS entries),
  `minorToPfrAmount`, `buildInvoiceRequest`, the stored-payload codec
  (`serializeIssuePayload`, `parseIssuePayload`), `checkInvoiceInput`, `retryDecision` with
  `DEFAULT_RETRY_POLICY`, `newRequestId` and `isRequestId`.
- `./pfr`: `PfrHttpProvider`. It takes `{ baseUrl, apiKey }`, reads no environment variable and
  never puts the key in a message or a result.
- `./mock`: `MockFiscalProvider`, Node only. Invoice numbers are prefixed `MOCK-`.
- `vectors/pfr-v1.json` (SHA-256 `58a2710c2fdde21af764d07bf2cf2495315dafbfbad5e9658279f07b93fe6650`),
  recorded from the POS code before the move and replayed by the package tests.
- `typesVersions` for `./pfr` and `./mock`, so CommonJS and `moduleResolution: node10` consumers
  resolve their types.
- Known behaviour kept until 0.1.1, because the vectors pin the old code: a base URL with a
  trailing slash gives `//api/invoices`, and a 2xx answer without an invoice number is returned
  as a success. Tax labels stay Latin (`Đ`, `A`).
- 4xx and 5xx `messages` from the device are copied into the error message. Do not show it to
  a cashier.
