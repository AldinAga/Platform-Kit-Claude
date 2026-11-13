/**
 * The POS stores money as integer minor units (para); the PFR wants decimal dinars. Rounding is
 * half-up on the minor value, so a stray fractional para never reaches the tax authority.
 */
export function minorToPfrAmount(minor: number): number {
  return Math.round(minor) / 100;
}
