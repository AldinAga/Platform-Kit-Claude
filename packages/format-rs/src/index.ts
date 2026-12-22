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

const INPUT = /^(-)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?(?:\s*(?:din\.?|RSD))?$/i;

/**
 * Strict amount input to integer para, or null. Accepts `1234`, `1234,5`, `1.234,50`, `-5,00`, with an optional
 * trailing din., din or RSD. Refuses anything ambiguous: a dot is only a thousands separator (`1234.50` is null,
 * not 1234,50 and not 123450), more than two decimals, spaces inside the number, a plus sign, an empty string,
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
const partsFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function belgradeParts(d: Date | string | number): Record<string, string> {
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) throw new RangeError('format-rs: invalid date');
  const out: Record<string, string> = {};
  for (const p of partsFormat.formatToParts(date)) out[p.type] = p.value;
  return out;
}

/** `03.11.2026.` for an instant, read in Europe/Belgrade (so 23:30 UTC on 2 Nov is already 3 Nov). */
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
 * Negative numbers use their absolute value; non-integers are always 'other'.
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

/** The keys the products already use: hotel (cash, card, transfer, card_link, ips_qr, advance, company_account) and POS (cash, card, voucher). */
export type PaymentMethod = 'cash' | 'card' | 'voucher' | 'transfer' | 'card_link' | 'ips_qr' | 'advance' | 'company_account';

// Labels as the products show them today (hotel-web lib/business.ts, POS seed.ts and admin-web money.ts).
const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Gotovina',
  card: 'Kartica',
  voucher: 'Vaučer',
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
