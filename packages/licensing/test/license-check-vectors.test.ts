import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifySignedLicenseCheck } from '../src/index.js';
import { buildLicenseCheckVectors, type LicenseCheckVectorFile } from '../scripts/generate-vectors.js';

const file: LicenseCheckVectorFile = JSON.parse(
  readFileSync(new URL('../vectors/license-check-v1.json', import.meta.url), 'utf8')
);

describe('licence-check test vectors', () => {
  it('committed vectors match a fresh generation', () => {
    expect(buildLicenseCheckVectors()).toEqual(file);
  });

  it.each(file.cases)('$name', (c) => {
    const r = verifySignedLicenseCheck({
      signed: c.signed,
      keySet: c.trusted_keys ?? file.trusted_keys,
      expected: c.input.expected,
      now: new Date(c.input.now),
      ...(c.input.skewMs === undefined ? {} : { skewMs: c.input.skewMs }),
    });
    expect(r.ok).toBe(c.expect.ok);
    if (!c.expect.ok) expect(r).toMatchObject({ reason: c.expect.reason });
    // An accepted answer hands back the signed payload itself, never a rebuilt one.
    if (r.ok) expect(r.payload).toEqual((c.signed as { payload: unknown }).payload);
  });

  it('covers every rejection reason and an acceptance', () => {
    const outcomes = new Set(file.cases.map((c) => (c.expect.ok ? 'ok' : c.expect.reason)));
    expect([...outcomes].sort()).toEqual([
      'bad_format',
      'bad_signature',
      'expired',
      'expired_keyset',
      'missing_signed',
      'not_yet_valid',
      'ok',
      'unknown_key',
      'wrong_client',
      'wrong_installation',
      'wrong_nonce',
      'wrong_product',
    ]);
  });
});
