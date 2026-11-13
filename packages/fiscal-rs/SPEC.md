# @platform/fiscal-rs: Serbian PFR/ESIR invoicing, version 0

This document describes what `@platform/fiscal-rs` guarantees through its entry points:
`@platform/fiscal-rs`, `./pfr`, `./mock` and `./vectors/pfr-v1.json` (section 9 says which runs
where). Where this text and the reference implementation could be read differently, the
implementation and `vectors/pfr-v1.json` win; report the discrepancy so the text can be fixed.
Words in capitals (MUST, MUST NOT) are requirements.

The package was extracted from the POS gateway (`apps/site-gateway/src/components/fiscal`).
Version 0.1.0 keeps that behaviour exactly, including two known bugs (section 11). The vectors
were recorded from the old POS code before the move and are the proof.

## 1. Scope and status

The package builds a PFR invoice request from a stored document, sends it to a PFR/ESIR device
over its local HTTP JSON API, and maps the answer to a result or to a `FiscalProviderError`.
It also holds the amount conversion, the stored-payload codec, the input checks and the retry
policy. It has no runtime dependencies, reads no environment variable, writes no log and
contains no user-facing text.

**Not production-certified.** The POS design document
(`docs/superpowers/specs/2026-08-17-fiscalization-design.md` in the POS repository) states:

> **Status:** dev-safe integration layer, NOT production-certified. No real PFR/ESIR device,
> tax certificate, or `RS...` TIN is available in this environment — the real HTTP provider talks
> to the _shape_ of the Serbian eFiskalizacija PFR API (verified against public integrator docs),
> but has never been run against a real Poreska uprava sandbox. Going live requires: a certified
> L-PFR/V-PFR product, business fiscalization registration, and a real API key issued to that
> device.

That status carries over to this package unchanged. The vectors record what the code does, not
what a certified device accepts. A consumer MUST NOT present a receipt from this package as a
legally valid fiscal receipt before its own certification is done.

## 2. Wire request and response

`PfrHttpProvider.issueInvoice(endpoint, request)` sends one request:

- Method and URL: `POST ${endpoint.baseUrl}/api/invoices`. The base URL is joined as is
  (section 11 describes the trailing-slash case).
- Headers: `Authorization: Bearer <apiKey>`, `RequestId: <request.requestId>` and
  `Content-Type: application/json; charset=UTF-8`.
- Body: `JSON.stringify({ invoiceRequest })`. `JSON.stringify` does not escape non-ASCII, so
  `Đ`, `Ђ` and `Ćevapi u somunu` reach the device as typed.

`invoiceRequest` has these keys, in this order:

1. `invoiceType`, `transactionType`.
2. `referentDocumentNumber`, `referentDocumentDT`, `buyerId`: each present only when the value
   is truthy.
3. `payment`: a list of `{ amount, paymentType }`.
4. `items`: a list of `{ name, labels, totalAmount, unitPrice, quantity }`.
5. `cashier`: present only when truthy, so an empty string is omitted.

Allowed values: `invoiceType` is `Normal`, `Copy`, `Advance`, `Training` or `Proforma`;
`transactionType` is `Sale` or `Refund`; `paymentType` is `Cash`, `Card`, `WireTransfer`,
`Check`, `Voucher` or `Other`. These are exported as `INVOICE_TYPES`, `TRANSACTION_TYPES` and
`PAYMENT_TYPES`; the provider does not check a value against them.

A successful answer (HTTP 2xx other than 204, JSON body) maps as follows:

| Result field | Taken from |
| --- | --- |
| `invoiceNumber`, `verificationUrl`, `signature`, `sdcDateTime`, `totalAmount` | the same-named field |
| `qrCodeBase64` | `verificationQRCode` |
| `taxItems` | each entry reduced to `label`, `categoryName`, `rate`, `amount`; other fields are dropped. A missing or non-array `taxItems` gives `[]` |
| `invoiceImageBase64` | `invoiceImagePngBase64` if present, else `invoiceImageHtml`, else `null` |

Image precedence uses `??`. The PNG wins when both are present. The HTML string is returned as
is in the field named `...Base64`. The `journal` field is never returned: it MUST NOT be
printed. The only content allowed as the customer's fiscal receipt is `invoiceImageBase64`.

The provider does not validate a success body. A field the device omits comes back as
`undefined` (section 11).

The timeout (`timeoutMs`, default 15000) aborts the `fetch` through an `AbortController`. It is
cleared as soon as `fetch` returns, so it covers the wait for the response headers and not the
reading of the body. `fetchFn` defaults to the global `fetch`.

## 3. Amounts

The caller holds money as integer minor units (para). The PFR wants decimal dinars.
`minorToPfrAmount(minor)` is `Math.round(minor) / 100`. It is the only place a decimal is
produced. Examples from the vectors: `1` gives `0.01`, `1005` gives `10.05`, `123456789` gives
`1234567.89`, `2.5` gives `0.03`, `2.4` gives `0.02`, `0.5` gives `0.01`.

`Math.round` rounds a tie toward positive infinity. The vectors cover only non-negative values;
for a negative input the result follows `Math.round` (`-2.5` gives `-0.02`).

Quantity is passed through untouched, so `0.5` (kg) reaches the device as `0.5`.

## 4. The stored payload and its frozen field names

`serializeIssuePayload` writes the part of the request that cannot be derived from the document
row. The document row keeps the rest (`requestId`, `invoiceType`, `transactionType`,
`referentDocumentNumber`). The caller MUST write the payload in the same statement that creates
the document, so a retry after a restart rebuilds the same request.

The stored JSON is `{"items":[...],"payments":[...],"cashier":...,"referentDocumentDT":...}` in
exactly this key order. A key whose value is `undefined` is dropped by `JSON.stringify`. Item
keys are written in the order the caller built them; the vectors use `name`, `taxLabel`,
`totalAmountMinor`, `unitPriceMinor`, `quantity`. Payment keys are `amountMinor`, `paymentType`.

These names are frozen. Documents written by the old POS gateway already use them, and a
renamed field would turn a retryable document into a terminal one. Do not rename, reorder or
add a required field without a migration.

`parseIssuePayload(raw)` returns the payload or `null`. It returns `null` for a null or empty
column, text that is not JSON, JSON whose `items` or `payments` is not an array, and an empty
`items` or an empty `payments`. It does not look inside the entries. A `null` means the row
cannot be retried faithfully, and the caller MUST fail that document instead of guessing.

`buildInvoiceRequest(header, payload)` returns the `FiscalInvoiceRequest`:

- Each item becomes `{ name, labels: [taxLabel], totalAmount, unitPrice, quantity }` with the
  two amounts converted by section 3.
- Each payment becomes `{ amount, paymentType }` with the amount converted.
- `referentDocumentNumber` is the header value, with `null` turned into absent.
- `cashier` and `referentDocumentDT` come from the payload.
- `buyerId` is never set (section 11).

There is no fallback item or payment type. A missing payload is an error for the caller.

## 5. Input checks and their order

`checkInvoiceInput(invoice)` returns `null` or the first failure. The order is fixed:

1. `REFERENT_DOCUMENT_REQUIRED`: the transaction is a `Refund` or the invoice is a `Copy`
   (`requiresReferentDocument`), and `referentDocumentNumber` is falsy. An empty string counts
   as missing.
2. `PAYMENTS_TOTAL_MISMATCH`: the sum of `payments[].amountMinor` differs from
   `totalAmountMinor`. The failure carries `sumMinor` and `totalMinor`.
3. `ITEMS_TOTAL_MISMATCH`: the sum of `items[].totalAmountMinor` differs from
   `totalAmountMinor`. Same fields.

Comparison is strict `!==` on the numbers. When both payments and items are wrong, the answer
is the payments failure. The function does not reject empty lists: an invoice with no items,
no payments and a total of 0 passes. The caller MUST reject empty lists before it stores
anything. `parseIssuePayload` rejects them on replay.

`isOncePerOrder(invoiceType)` is `true` for every type except `Copy`.

The messages for these codes are the caller's. POS answers HTTP 400 with Serbian text and the
code.

## 6. The error table

Every failure of `issueInvoice` is a `FiscalProviderError` with `message`, `retryable`,
`errorCode?` and `httpStatus?`, except the case in the last row.

| Situation | `retryable` | `errorCode` | `httpStatus` | `message` |
| --- | --- | --- | --- | --- |
| `baseUrl` or `apiKey` is null, undefined or empty | false | `PROFILE_INCOMPLETE` | none | `PFR endpoint is missing baseUrl or apiKey` |
| `fetch` rejects (refused, reset, timeout) | true | `NETWORK_ERROR` | none | the error's message, or `Unknown fiscal provider network error` |
| HTTP 204 | true | `EMPTY_RESPONSE` | 204 | `PFR returned 204 No Content for invoice issuance` |
| Body is not JSON | status >= 500 | `INVALID_RESPONSE_BODY` | the status | `PFR response was not valid JSON` |
| Status outside 2xx, JSON body | status >= 500 | the body's `errorCode`, else the status as a string | the status | the body's `messages` if it is a string, else `PFR returned HTTP <status>` |
| Status 2xx, body `null` | not a `FiscalProviderError` | | | a `TypeError` |

Notes:

- `PROFILE_INCOMPLETE` is thrown before any request, so nothing is sent.
- `errorCode` is whatever the body holds. A numeric `errorCode` stays a number (the vectors have
  `2100`), so the type is `string | number`. A caller that needs a string MUST convert it.
- Apart from 204, every status below 500 is terminal, including 408 and 429.
- The API key goes only into the `Authorization` header. It never appears in a message or a
  result of this package.
- **4xx and 5xx `messages` are copied into the error message.** A device that echoes request
  text, a header or an internal path in `messages` puts that text into the message, and the
  caller usually stores the message in `last_error`. The message is developer text. A caller
  MUST NOT show it to a cashier or a guest.

## 7. The retry policy

`retryDecision(attemptCount, retryable, policy?)` answers `{ terminal: true }` or
`{ terminal: false, delayMs }`. `attemptCount` is the number of attempts made so far, including
the one that just failed.

- A non-retryable error is terminal at once.
- A retryable error is terminal when `attemptCount >= maxAttempts`.
- Otherwise `delayMs = min(baseBackoffMs * 2^(attemptCount - 1), maxBackoffMs)`.

`DEFAULT_RETRY_POLICY` is `maxAttempts` 5, `baseBackoffMs` 3000, `maxBackoffMs` 120000. With it
the delays are 3000, 6000, 12000 and 24000 ms, and the fifth failure is terminal.

The package only decides. The caller owns the clock, the worker and the stored attempt count.
Every retry MUST reuse the document's `requestId`, because the PFR returns the original result
for a repeated `RequestId` instead of issuing twice.

## 8. RequestId

`newRequestId()` returns 32 lower-case hex characters: a UUID from `globalThis.crypto` with the
dashes removed. It calls `crypto.randomUUID`, which a browser provides only in a secure context
(HTTPS or localhost). Over plain HTTP, `newRequestId()` throws a `TypeError`. Importing the root
entry is safe either way. `isRequestId(s)` is true for exactly `/^[0-9a-f]{32}$/` (upper case fails).
The provider sends `request.requestId` as given and does not call `isRequestId`.

## 9. Entries and browser safety

The package has four entries. The root imports no Node builtin, with or without the `node:`
prefix, and `newRequestId` uses `globalThis.crypto` for that reason. The package declares
`"sideEffects": false`. A scan test walks the root's imports and fails on a builtin, on a file
on disk the walk does not reach, and on any import of `./pfr` or `./mock`.

| Entry | Runs in | Exports |
| --- | --- | --- |
| `@platform/fiscal-rs` | browser and Node | the wire types, `INVOICE_TYPES`, `TRANSACTION_TYPES`, `PAYMENT_TYPES`, `FISCAL_COMPLIANCE_MODES`, `DEFAULT_COMPLIANCE_MODE`, `FISCAL_DOCUMENT_STATUSES`, `PfrEndpoint`, `FiscalProvider`, `FiscalProviderError`, `isFiscalProviderError`, `minorToPfrAmount`, the payload codec and `buildInvoiceRequest` (sections 3-4), `checkInvoiceInput`, `requiresReferentDocument`, `isOncePerOrder` (section 5), `retryDecision`, `DEFAULT_RETRY_POLICY` (section 7), `newRequestId`, `isRequestId` (section 8) |
| `@platform/fiscal-rs/pfr` | Node and other server runtimes only | `PfrHttpProvider`, `FetchLike`, `PfrHttpProviderOptions` |
| `@platform/fiscal-rs/mock` | Node only | `MockFiscalProvider`, which needs the `crypto` builtin and `Buffer`. The source imports `node:crypto`; the build strips the prefix, so `dist` imports bare `crypto` |
| `@platform/fiscal-rs/vectors/pfr-v1.json` | anywhere | the recorded vectors (section 10) |

`./pfr` imports no builtin, but it holds the PFR API key and a browser MUST NOT call a PFR
device, so it is server-only by policy. It needs a global `fetch` and `AbortController`
(Node 20 has both) unless `fetchFn` is given.

`./mock` is a runtime entry, not a test helper: a consumer may resolve it for every profile
that does not use the real provider. It never talks to a device. Its invoice numbers are
`MOCK-<requestId>`, its `signature` is a fresh `randomUUID()`, its `invoiceImageBase64` is
`null`, and its `totalAmount` is a plain float sum of the item totals with no rounding
(`0.1 + 0.2` gives `0.30000000000000004`). A mock receipt MUST NOT reach a customer.

**Error identity.** The CJS build inlines its own copy of `FiscalProviderError` into each
entry, so an error thrown by `./pfr` is not `instanceof` the class exported by the root. Test
errors with `isFiscalProviderError(e)`, never with `instanceof`. The function checks a brand,
`Symbol.for('@platform/fiscal-rs/FiscalProviderError')`, which is the same in every copy. A test
builds the CJS output and pins both facts. The ESM build shares one class, but code that may be
bundled either way MUST still use the function.

**Types.** Every subpath resolves its types under TypeScript `moduleResolution`
`node16`/`nodenext`, `bundler` and legacy `node10`. The last one ignores `exports`, so the
package carries `typesVersions` that point `pfr` and `mock` at `dist/**/*.d.cts`, and the root
`types` field points at `dist/index.d.cts`. There is no `"*"` fallback, because it would
rewrite the root path too. The tests assert the `typesVersions` mapping and that every entry
builds; resolution under the three modes is checked by the review gate, not by a test in the
package.

## 10. Vectors and their SHA-256

`vectors/pfr-v1.json` holds the behaviour of the old POS code, recorded once as literal JSON
and never regenerated from this package. Its SHA-256 is

```
58a2710c2fdde21af764d07bf2cf2495315dafbfbad5e9658279f07b93fe6650
```

A test pins that value, and the POS repository pins the same file. Any edit, even whitespace,
is a new vector version and MUST be reviewed as a change of contract.

| Section | Cases | Replayed against |
| --- | --- | --- |
| `amounts` | 11 | `minorToPfrAmount` |
| `requests` | 8 | `buildInvoiceRequest`, the stored string, and the HTTP call of `PfrHttpProvider` |
| `responses` | 14 | `PfrHttpProvider` (results and errors, section 6) |
| `storedPayloads` | 8 (1 usable) | `parseIssuePayload` |
| `retry` | 4 | `retryDecision` |
| `validation` | 11 (9 refused, 2 accepted) | `checkInvoiceInput` |
| `mock` | 3 | `MockFiscalProvider` |

Each section has a floor below the current count (amounts 9, requests 8, responses 12,
storedPayloads 6, retry 3, validation 7, mock 2). A loader that finds fewer cases throws, so a
lost section cannot pass as "all vectors pass".

Two things in the file need a reading rule:

- `validation[].route` records what the POS HTTP route answered. This package does not replay
  it; only `expected` is replayed. In the two accepted cases `route.body` is `null`. That means
  "status 201 and the document was stored with status `succeeded`", not "an empty body". The
  real 201 body contains a generated document, so it was not recorded.
- The request vectors use the Latin `Đ` (U+0110) and `A` as tax labels. The recorded device
  responses use the Cyrillic `Ђ` (U+0402). The package passes a label through unchanged.

## 11. Known behaviour kept until 0.1.1, and what is deliberately absent

POS switches to this package without a change in behaviour, so the vectors pin the old code,
bugs included. These are fixed in 0.1.1 together with new vectors.

1. **Trailing slash.** The URL is `${baseUrl}/api/invoices`. A base URL ending in `/` gives
   `http://host//api/invoices`. Until 0.1.1 the caller MUST strip a trailing slash.
2. **A 2xx answer without an invoice number is a success.** The provider does not check the
   body. A 200 with `{}` returns a result whose `invoiceNumber`, `verificationUrl`,
   `qrCodeBase64`, `signature`, `sdcDateTime` and `totalAmount` are `undefined`, so a caller
   records a succeeded document with no invoice number. A 2xx body that is JSON but not an
   object (`5`, `[]`) behaves the same, and a body of `null` throws a `TypeError` (section 6).
   Until 0.1.1 the caller SHOULD check `invoiceNumber` before it marks a document succeeded.
3. **Latin tax labels.** POS keeps sending `Đ` and `A` (section 10). The Cyrillic labels wait
   for a later release.

Deliberately absent from this package:

- **Tax-label mapping.** The label on each item is the caller's. The package does not map a
  product's tax group to `Ђ`, `Е` or any other label.
- **Journal.** The device's `journal` text is dropped and never returned.
- **Advance linking.** An `Advance` invoice is sent like any other. Linking an advance to the
  final invoice, and the settlement amounts that needs, are the caller's.
- **Buyer PIB.** `buildInvoiceRequest` never sets `buyerId`. The provider forwards a `buyerId`
  that a caller adds to the request itself, but nothing in the package produces one.
- **A provider conformance suite.** There are two providers, `pfr` and `mock`. The vectors are
  their contract. A third implementation will need a suite.
- **Storage, workers, profiles, environment lookup and screens.** The caller resolves the API
  key and passes it in `PfrEndpoint`.
