/**
 * Money and CurrencyCode, copied verbatim from the POS `@pos/contracts`
 * (packages/contracts/src/money.ts) so this package has no runtime or
 * workspace dependency. Keep in sync by hand; behaviour must not diverge.
 */

/**
 * ISO 4217 currency codes supported by the system
 */
export type CurrencyCode =
  | 'RSD' // Serbian Dinar (no minor units, but we treat para as minor)
  | 'EUR' // Euro
  | 'USD' // US Dollar
  | 'GBP' // British Pound
  | 'CHF' // Swiss Franc
  | 'HRK' // Croatian Kuna (legacy support)
  | 'BAM'; // Bosnia-Herzegovina Convertible Mark

/**
 * Money value object - immutable representation of monetary amounts
 */
export interface Money {
  readonly amount_minor: number;
  readonly currency_code: CurrencyCode;
}
