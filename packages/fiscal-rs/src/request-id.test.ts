import { describe, expect, it } from 'vitest';
import { isRequestId, newRequestId } from './request-id.js';

describe('request id', () => {
  it('newRequestId is 32 lower-case hex and differs between calls', () => {
    const a = newRequestId();
    const b = newRequestId();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(isRequestId(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('isRequestId rejects a dashed uuid and 33 characters', () => {
    expect(isRequestId('123e4567-e89b-12d3-a456-426614174000')).toBe(false);
    expect(isRequestId('a'.repeat(33))).toBe(false);
    expect(isRequestId('a'.repeat(31))).toBe(false);
    expect(isRequestId('A'.repeat(32))).toBe(false);
    expect(isRequestId('a'.repeat(32))).toBe(true);
  });
});
