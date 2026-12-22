# @platform/money

Novac za proizvode platforme (preuzet iz POS-ovog `@pos/money`). Sva računica ide na celim brojevima u
najmanjoj jedinici (`fromMinor`, `fromMajor`, `zero`, `add`, `subtract`, `multiply`, `divide`, `distribute`,
`allocate`, `abs`, `negate`), bez decimalnih grešaka. Uz to: registar valuta (`getCurrency`) i formatiranje
(`format`, `formatReceipt`).

```ts
import { fromMajor, add, format } from '@platform/money';
format(add(fromMajor(10, 'RSD'), fromMajor(2.5, 'RSD')));
```

Zaokruživanje je „pola od nule“ (2,5 → 3, −2,5 → −3), pa storno poništava original; za PDV koristiti `mulDivRound(iznos, brojilac, imenilac)` (celobrojno, bez floata). Detalji: `CHANGELOG.md`. Granice: `distribute` i `multiply`/`divide`/`allocate` računaju u floatu, pa su tačni do oko 10^15 najmanjih jedinica (iznos × činilac mora ostati ispod 2^53); iznad toga i za PDV koristiti `mulDivRound` (BigInt). `roundHalfAwayFromZero` je javni izvoz; proizvod ga ne mora koristiti.

Ugovor ne postoji kao poseban dokument: ponašanje je ono iz testova u `src/`.
Test: `pnpm --filter @platform/money test`. Proizvodi ga uzimaju kao vendorovani tarball (`docs/releasing.md`).
