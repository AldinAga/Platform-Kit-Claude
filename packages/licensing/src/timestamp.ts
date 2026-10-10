// Zone-less timestamps are parsed as local time by Date.parse, which would make
// the verdict depend on the machine's time zone; only explicit UTC is accepted.
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** Parses a strict UTC timestamp; NaN when the shape or the calendar date is wrong. */
export function parseUtc(s: string): number {
  return UTC_TIMESTAMP.test(s) ? Date.parse(s) : NaN;
}
