// Zone-less timestamps are parsed as local time by Date.parse, which would make
// the verdict depend on the machine's time zone; only explicit UTC is accepted.
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

/**
 * Parses a strict UTC timestamp; NaN when the shape or the calendar date is wrong.
 *
 * The regex only checks the shape, and Date.parse is lenient beyond it: it rolls
 * "T24:00:00" over to the next day, so "2026-11-09T24:00:00Z" would pass as
 * 2026-11-10. Re-serialising and comparing the date-time fields proves the input
 * names a real instant, so two implementations cannot disagree about what
 * "2026-02-30" means.
 */
export function parseUtc(s: string): number {
  if (!UTC_TIMESTAMP.test(s)) return NaN;
  // Date.parse is only specified for 3 fractional digits; cut or pad to exactly 3
  // (truncating, so .9999 is still the same millisecond as .999) and parse that.
  const ms = Date.parse(s.replace(/(\.\d+)?Z$/, (_m, f?: string) => `.${((f ?? '').slice(1) + '000').slice(0, 3)}Z`));
  if (Number.isNaN(ms)) return NaN;
  // The first 19 characters are YYYY-MM-DDTHH:MM:SS; any fraction is a shape
  // concern already handled by the regex.
  if (new Date(ms).toISOString().slice(0, 19) !== s.slice(0, 19)) return NaN;
  return ms;
}
