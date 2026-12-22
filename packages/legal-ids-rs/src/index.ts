// Serbian identifiers of a legal entity, as pure functions (no dependencies).
// PIB, JMBG and the bank account number carry a check number; the matični broj is checked for its shape only
// (its check digit algorithm is not confirmed on real numbers).
// Moved from the Hotelski sistem (apps/hotel-api/src/legal/legal-ids.ts) with its vectors.
// @author Ald1n <https://ald1n.com>

const isDigits = (v: unknown, n: number): v is string => typeof v === 'string' && v.length === n && /^[0-9]+$/.test(v);

/** PIB: nine digits, the last one is the ISO 7064 MOD 11,10 check digit of the first eight. */
export function isValidPib(v: string): boolean {
  if (!isDigits(v, 9)) return false;
  let p = 10;
  for (let i = 0; i < 8; i++) {
    let s = (Number(v[i]) + p) % 10;
    if (s === 0) s = 10;
    p = (2 * s) % 11;
  }
  return (11 - p) % 10 === Number(v[8]);
}

/** DDMMYYY of a JMBG as a real calendar day (YYY 000..799 are 2000..2799, 800..999 are 1800..1999). */
function isRealJmbgDate(v: string): boolean {
  const day = Number(v.slice(0, 2));
  const month = Number(v.slice(2, 4));
  const yyy = Number(v.slice(4, 7));
  const year = yyy < 800 ? 2000 + yyy : 1000 + yyy;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/** The JMBG check digit of the first twelve digits. */
function jmbgCheckDigit(v: string): number {
  const d = (i: number) => Number(v[i]);
  const sum = 7 * (d(0) + d(6)) + 6 * (d(1) + d(7)) + 5 * (d(2) + d(8)) + 4 * (d(3) + d(9)) + 3 * (d(4) + d(10)) + 2 * (d(5) + d(11));
  const m = 11 - (sum % 11);
  return m > 9 ? 0 : m;
}

/** JMBG: thirteen digits, a real birth date in the first seven and the check digit last. */
export function isValidJmbg(v: string): boolean {
  if (!isDigits(v, 13)) return false;
  return isRealJmbgDate(v) && jmbgCheckDigit(v) === Number(v[12]);
}

/**
 * Why a JMBG is refused, for the message: 'format' (not thirteen ASCII digits), 'date' or 'check_digit'; null when valid.
 *
 * Unconfirmed rule: a remainder of 1 (11 - 1 = 10) is accepted with check digit 0, as most published validators do;
 * one source says such a number is never issued. Accepting it can only let an unissued number pass, never refuse a real one.
 */
export function jmbgFault(v: string): 'format' | 'date' | 'check_digit' | null {
  if (!isDigits(v, 13)) return 'format';
  if (!isRealJmbgDate(v)) return 'date';
  return jmbgCheckDigit(v) === Number(v[12]) ? null : 'check_digit';
}

/** Matični broj: exactly eight digits. Only the shape: no check digit algorithm is applied (it is unconfirmed), so this does not say the number exists. */
export function hasMbShape(v: string): boolean {
  return isDigits(v, 8);
}

const ACCOUNT_HYPHENATED = /^([0-9]{3})-([0-9]{1,13})-([0-9]{2})$/;

/**
 * The 18 digits of a bank account number (bank 3 + number padded with zeros to 13 + control 2) from
 * `160-1-73`, `160-0000000000001-73` or `160000000000000173`; null for anything else. Does not check the control number.
 */
export function bankAccountDigits(v: string): string | null {
  if (typeof v !== 'string') return null;
  const m = ACCOUNT_HYPHENATED.exec(v);
  if (m) return m[1] + m[2].padStart(13, '0') + m[3];
  return isDigits(v, 18) ? v : null;
}

/** `160-0000000000001-73` from any form `bankAccountDigits` accepts (the dashes are the caller's to put back); null otherwise. */
export function formatBankAccount(v: string): string | null {
  const d = bankAccountDigits(v);
  return d === null ? null : `${d.slice(0, 3)}-${d.slice(3, 16)}-${d.slice(16)}`;
}

/** Only the shape of a bank account number: bank code (3), number (1 to 13), control (2), with hyphens or as 18 digits. */
export function hasBankAccountShape(v: string): boolean {
  return bankAccountDigits(v) !== null;
}

/**
 * Bank account number with its control number checked: ISO 7064 MOD 97-10 as the National Bank of Serbia defines it,
 * control = 98 - ((first 16 digits x 100) mod 97). It says the number is well formed, not that the account exists.
 */
export function isValidBankAccount(v: string): boolean {
  const d = bankAccountDigits(v);
  if (d === null) return false;
  let r = 0;
  for (const ch of d.slice(0, 16)) r = (r * 10 + Number(ch)) % 97;
  r = (r * 100) % 97;
  return 98 - r === Number(d.slice(16));
}

export const JMBG_MASK_CHAR = '•';

/** Nine bullets and the last four digits. THROWS a TypeError for anything that is not a thirteen-digit JMBG (so a short value is never echoed whole): the caller must catch it or validate first. */
export function maskJmbg(v: string): string {
  if (!isDigits(v, 13)) throw new TypeError('maskJmbg: expected a 13-digit JMBG');
  return JMBG_MASK_CHAR.repeat(9) + v.slice(-4);
}
