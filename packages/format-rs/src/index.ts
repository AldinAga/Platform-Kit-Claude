// Serbian formatting as pure functions. Amounts are integer minor units (para), as in @platform/money.
// @author Ald1n <https://ald1n.com>

export type RsdSymbol = 'din.' | 'RSD';

const NBSP = '\u00a0';

/**
 * `1.234,50 din.` or `1.234,50 RSD` from integer para. The symbol is required: the screens use 'din.', fiscal
 * documents, invoices and exports use 'RSD', and a default would hide which one a caller meant.
 * Plain arithmetic on the digits, no Intl, so every runtime gives the same text.
 */
export function formatRsd(minor: number, options: { symbol: RsdSymbol }): string {
  const symbol = options?.symbol;
  if (symbol !== 'din.' && symbol !== 'RSD') throw new TypeError("formatRsd: symbol must be 'din.' or 'RSD'");
  if (!Number.isSafeInteger(minor)) throw new RangeError('formatRsd: minor must be a safe integer');
  const abs = Math.abs(minor);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const para = String(abs % 100).padStart(2, '0');
  return `${minor < 0 ? '-' : ''}${whole},${para}${NBSP}${symbol}`;
}

const INPUT = /^(-)?([1-9]\d{0,2}(?:\.\d{3})+|0|[1-9]\d*)(?:,(\d{1,2}))?(?:[ \u00a0]?(?:din\.?|RSD))?$/i;

/**
 * Strict amount input to integer para, or null. Accepts `1234`, `1234,5`, `1.234,50`, `-5,00`, with an optional
 * trailing din., din or RSD. Refuses anything ambiguous: a dot is only a thousands separator (`1234.50` is null,
 * not 1234,50 and not 123450; `0.500` is null too), leading zeros, more than two decimals, spaces inside the number, a plus sign, an empty string,
 * and amounts beyond 2^53 para.
 */
export function parseRsdInput(text: string): number | null {
  if (typeof text !== 'string') return null;
  const m = INPUT.exec(text.trim());
  if (!m) return null;
  const whole = Number(m[2].replace(/\./g, ''));
  const para = m[3] === undefined ? 0 : Number(m[3].padEnd(2, '0'));
  const minor = whole * 100 + para;
  if (!Number.isSafeInteger(minor)) return null;
  return m[1] ? (minor === 0 ? 0 : -minor) : minor;
}

const TZ = 'Europe/Belgrade';
// Built on first use: a runtime without tz data must not break the import (formatRsd needs no Intl).
let partsFormat: Intl.DateTimeFormat | undefined;
const belgradeFormat = (): Intl.DateTimeFormat => (partsFormat ??= new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}));

// Anchored on the ISO shape (a bare 'T' between date and time, no spaces): '11-03-2026' or '3-Nov-2026' would otherwise
// end in what looks like an offset and be read in the host's zone by the engine.
const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):?(\d{2}))$/i;

// Instants this package formats: from 1899-12-31T23:00Z (1900 in Belgrade) up to, excluding, 2999-12-31T23:00Z (3000 there).
// Checked on the epoch value, not on Intl's year, which prints a BCE year without its era (-2025 shows as 2026).
const MIN_MS = Date.UTC(1899, 11, 31, 23);
const MAX_MS = Date.UTC(2999, 11, 31, 23);

/**
 * The engine rolls 2026-02-30 over to 2026-03-02 and reads 24:00 as the next midnight; an ISO string whose own month,
 * day or hour do not exist is refused instead. Minutes, seconds and offsets out of range the engine already rejects
 * (the vectors prove it), so they are not checked twice.
 */
function isoFieldsExist(m: RegExpExecArray): boolean {
  const [y, mo, d, h] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCDate() === d && h < 24; // a rolled-over date always changes the day
}

function belgradeParts(d: Date | string | number): Record<string, string> {
  // A string without a zone ('2026-11-03T10:00:00', '2026-11-03') would be read in the host's zone and differ per
  // machine, so only strings that name an instant (Z or an offset) are accepted.
  if (typeof d === 'string') {
    const m = ISO_WITH_ZONE.exec(d);
    if (!m) throw new RangeError('format-rs: a date string must be ISO 8601 with Z or an offset, like 2026-11-03T14:05:00+01:00');
    if (!isoFieldsExist(m)) throw new RangeError('format-rs: that date or time does not exist');
  }
  if (!(d instanceof Date) && typeof d !== 'string' && typeof d !== 'number') throw new TypeError('format-rs: expected Date, ISO string with zone, or epoch milliseconds');
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) throw new RangeError('format-rs: invalid date');
  if (date.getTime() < MIN_MS || date.getTime() >= MAX_MS) throw new RangeError('format-rs: year outside 1900-2999');
  const out: Record<string, string> = {};
  for (const p of belgradeFormat().formatToParts(date)) out[p.type] = p.value;
  return out;
}

/** `03.11.2026.` for an instant (Date, epoch ms, or ISO string with Z/offset; years 1900-2999), read in Europe/Belgrade (so 23:30 UTC on 2 Nov is already 3 Nov). */
export function formatDate(d: Date | string | number): string {
  const p = belgradeParts(d);
  return `${p.day}.${p.month}.${p.year}.`;
}

/** `03.11.2026. 14:05` in Europe/Belgrade, 24-hour clock. */
export function formatDateTime(d: Date | string | number): string {
  const p = belgradeParts(d);
  return `${p.day}.${p.month}.${p.year}. ${p.hour}:${p.minute}`;
}

/**
 * Serbian plural form: one (1, 21, 101, not 11), few (2-4, 22-24, not 12-14), other (everything else, 0 and 11-14).
 * Negative numbers use their absolute value; non-integers are always 'other' (a deliberate choice: CLDR would call 1.1 'one').
 */
export function pluralForm(n: number): 'one' | 'few' | 'other' {
  if (!Number.isInteger(n)) return 'other';
  const a = Math.abs(n);
  const last = a % 10;
  const last2 = a % 100;
  if (last === 1 && last2 !== 11) return 'one';
  if (last >= 2 && last <= 4 && (last2 < 12 || last2 > 14)) return 'few';
  return 'other';
}

/** `plural(5, ['noć', 'noći', 'noći'])` → picks by `pluralForm`; the forms are [one, few, other]. */
export function plural(n: number, forms: readonly [string, string, string]): string {
  const f = pluralForm(n);
  return f === 'one' ? forms[0] : f === 'few' ? forms[1] : forms[2];
}

/** The keys the products already use: hotel (cash, card, transfer, card_link, ips_qr, advance, company_account) and POS (cash, card, voucher, bank_transfer, online, other). */
export type PaymentMethod = 'cash' | 'card' | 'voucher' | 'bank_transfer' | 'online' | 'other' | 'transfer' | 'card_link' | 'ips_qr' | 'advance' | 'company_account';

// Labels as the products show them today (hotel-web lib/business.ts, POS seed.ts and admin-web money.ts).
const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Gotovina',
  card: 'Kartica',
  voucher: 'Vaučer',
  bank_transfer: 'Virman',
  online: 'Online',
  other: 'Ostalo',
  transfer: 'Virman',
  card_link: 'Link za plaćanje',
  ips_qr: 'IPS QR',
  advance: 'Avans',
  company_account: 'Na račun firme',
};

/** Label of a payment method, or null for a method this package does not know (the caller decides what to show). */
export function paymentLabel(method: string): string | null {
  return Object.prototype.hasOwnProperty.call(PAYMENT_LABELS, method) ? PAYMENT_LABELS[method as PaymentMethod] : null;
}
