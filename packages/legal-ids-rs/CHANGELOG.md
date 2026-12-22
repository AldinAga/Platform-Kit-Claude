# Changelog

## 0.1.0

First release. `isValidPib`, `isValidJmbg`, `jmbgFault`, `isValidMb`, `isValidBankAccount`, `maskJmbg`, moved from the Hotelski sistem with its vectors (`vectors/legal-ids-v1.json`).

Differences from the hotel copy: non-string input returns `false` instead of throwing or coercing; digits are ASCII only (explicit `[0-9]`); `maskJmbg` throws `TypeError` unless given a 13-digit string (the hotel copy masked any string, so a short value was echoed whole).
