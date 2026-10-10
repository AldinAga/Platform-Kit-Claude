const ALPHABET = /^[A-Za-z0-9_-]*$/;

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

export function fromBase64Url(text: string): Uint8Array {
  // Buffer's decoder silently skips foreign characters (including '+', '/'
  // and '='), so strictness has to be enforced here.
  if (!ALPHABET.test(text)) {
    throw new Error('fromBase64Url: character outside the base64url alphabet');
  }
  const decoded = new Uint8Array(Buffer.from(text, 'base64url'));
  // A signature input must have exactly one encoding. Buffer accepts a length of
  // 1 mod 4 and non-zero trailing bits, so the round trip is the real check.
  if (toBase64Url(decoded) !== text) {
    throw new Error('fromBase64Url: non-canonical base64url');
  }
  return decoded;
}
