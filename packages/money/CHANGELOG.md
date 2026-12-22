# Changelog

## 0.3.0

Behaviour change for NEGATIVE amounts (a minor bump on 0.x: `^0.2.1` consumers do not pick it up silently).

- Rounding is half away from zero for negative halves too (`roundHalfAwayFromZero`, exported). `Math.round` rounds a negative half toward +infinity (-0.5 gave -0, -2.5 gave -2), so a storno of an amount whose share is an exact half differed from the original by 1 minor unit: 5 minor x 0.1 gives 1, but -5 x 0.1 gave 0. Real halves are 5 x 0.1, 1 x 0.5, 2 x 0.25, and the VAT inside a gross amount at 20/120 (3 minor is exactly 0.5). VAT at 20% on the whole amount (3 x 0.2 = 0.6) never lands on a half and did not change.
- What changes: `fromMajor`, `multiply`, `divide`, `allocate`, `roundToMinor` and `round(..., 'nearest')` for NEGATIVE halves, which includes a negative factor or divisor with a positive amount (`multiply(5, -0.5)` was -2, now -3; `divide(5, -2)` likewise). Results for non-negative inputs and factors are identical to 0.2.x (pinned in the tests against `Math.round`).
- `distribute` for negative amounts: parts now sum to the amount (`distribute(-5, 2)` was `[-3, -3]`, sum -6; now `[-3, -2]`). Positive amounts unchanged.
- `fromMinor` and every rounding result never yield `-0`.
- New `mulDivRound(money, num, den)`: exact integer `money x num / den` (BigInt), half away from zero. Use it for tax (`mulDivRound(gross, 20, 120)`, `mulDivRound(net, 2000, 10000)`) instead of `multiply(m, bp / 10000)`: floating point can miss or invent an exact half.
- Not changed: `allocate` stays the rounding method (not largest remainder); its sum is exact because the last share takes the remainder.

Consumers to check before adopting: golden files and stored totals with negative halves (refund, storno, discount lines) differ by 1 minor from 0.2.x; local VAT against the fiscal device (PFR); a product's own copy of this code.
