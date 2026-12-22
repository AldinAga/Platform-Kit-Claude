# Changelog

## 0.2.2

- Fix: rounding is now half away from zero for negative amounts too (`roundHalfAwayFromZero`, exported). `Math.round` rounds a negative half toward +infinity (-0.5 gave -0, -2.5 gave -2), so a reversal (storno) of an odd amount differed from the original by 1 minor unit: 1 minor of VAT stayed on the books. Affects `fromMajor`, `multiply`, `divide`, `allocate`, `roundToMinor` and `round(..., 'nearest')` for negative halves only; positive amounts are unchanged.
- `fromMinor` and every rounding result never yield `-0`.
- Not changed: floating point error in the input (for example `1.005 * 100`); callers that need exact VAT should use integer minor units and integer basis points.
