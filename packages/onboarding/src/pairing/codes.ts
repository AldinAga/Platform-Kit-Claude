/**
 * One pairing-code format for every producer and consumer (the API that issues codes, the page
 * that shows them, the device that types them). Keeping the alphabet, length and normalisation in
 * one place means a code one side prints is always one the other side accepts.
 *
 * This module is browser-safe on purpose: no `node:` imports. Hashing needs `node:crypto` and
 * lives in ./hash.ts, reachable only through the `./pairing/node` entry.
 */

/** Human-typeable: no 0/O and no 1/I, which cannot be told apart on a receipt or a phone. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;
/** A code is valid for 10 minutes; single-use; stored only as its SHA-256. */
export const DEFAULT_TTL_MS = 10 * 60 * 1000;

/**
 * Defaults to the Web Crypto global, which Node 20, browsers and React Native's polyfill all
 * provide, so no `node:crypto` import is needed. `random` exists so tests can inject bytes.
 *
 * `byte % 32` is unbiased only because 32 divides 256: every alphabet character is hit by exactly
 * eight byte values. Changing the alphabet length breaks that, and a test pins it.
 */
export function generateCode(
  random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
): string {
  const bytes = random(CODE_LENGTH);
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return code;
}

/**
 * Strips what a person adds when typing a displayed code (spaces, hyphens) and uppercases.
 * Deliberately no `0 -> O` / `1 -> I` mapping: the alphabet holds none of 0, 1, O, I, so a mapped
 * character could never match a stored code anyway, and "helpfully" guessing would hide the typo.
 */
export function normalizeCode(s: string): string {
  return s.replace(/[\s-]+/g, '').toUpperCase();
}

/** 'K7QM3XPA' -> 'K7QM 3XPA' for display. */
export function formatCode(s: string): string {
  const half = CODE_LENGTH / 2;
  return `${s.slice(0, half)} ${s.slice(half)}`;
}
