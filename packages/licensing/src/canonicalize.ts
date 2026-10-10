/**
 * RFC 8785 (JCS) canonical JSON.
 *
 * Signer and verifier must produce byte-identical text from the same value, so
 * anything JSON cannot represent faithfully throws instead of being coerced or
 * skipped: a silently dropped key would let the signed JSON and the delivered
 * JSON differ.
 */
export function canonicalize(value: unknown): string {
  if (value === null) return 'null';

  switch (typeof value) {
    case 'boolean':
    case 'string':
      return JSON.stringify(value);
    case 'number':
      // NaN and +/-Infinity serialize to "null" in JSON.stringify, which would
      // sign something other than what was given.
      if (!Number.isFinite(value)) {
        throw new TypeError('canonicalize: non-finite number is not representable');
      }
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalize(item)).join(',')}]`;
      }
      // Date, Map, Set etc. have no own enumerable keys and would be signed as
      // {}; refuse rather than sign something other than what was given.
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError('canonicalize: non-plain object is not representable');
      }
      // Default sort compares UTF-16 code units, which is what JCS requires.
      const keys = Object.keys(value as Record<string, unknown>).sort();
      const members = keys.map((key) => {
        const member = (value as Record<string, unknown>)[key];
        return `${JSON.stringify(key)}:${canonicalize(member)}`;
      });
      return `{${members.join(',')}}`;
    }
    default:
      // undefined, function, bigint, symbol
      throw new TypeError(`canonicalize: ${typeof value} is not representable`);
  }
}
