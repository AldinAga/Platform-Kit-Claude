# Changelog

## 0.1.0

First release. `isValidPib`, `isValidJmbg`, `jmbgFault`, `hasMbShape`, `isValidBankAccount`, `maskJmbg`, moved from the Hotelski sistem with its vectors (`vectors/legal-ids-v1.json`).

Differences from the hotel copy: non-string input returns `false` instead of throwing or coercing; digits are ASCII only (explicit `[0-9]`); `maskJmbg` throws `TypeError` unless given a 13-digit string (the hotel copy masked any string, so a short value was echoed whole).

Changes from the hotel copy that matter to callers:

- `isValidBankAccount` now checks the control number (NBS, MOD 97-10); the hotel copy checked the shape only. New: `hasBankAccountShape`, `bankAccountDigits`, `formatBankAccount`. 18 digits without dashes are accepted.
- `isValidMb` is now `hasMbShape` (length only, not a check of the number).
- `jmbgFault` returns `'format'` for input that is not thirteen ASCII digits (the hotel copy returned `null`, the same as for a valid number).

