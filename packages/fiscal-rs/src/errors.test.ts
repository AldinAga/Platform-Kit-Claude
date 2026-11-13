import { describe, expect, it, vi } from 'vitest';
import { FiscalProviderError, isFiscalProviderError } from './errors.js';

describe('FiscalProviderError', () => {
  it('keeps message, retryable, errorCode, httpStatus and name', () => {
    const e = new FiscalProviderError('PFR returned HTTP 503', true, '503', 503);
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe('PFR returned HTTP 503');
    expect(e.retryable).toBe(true);
    expect(e.errorCode).toBe('503');
    expect(e.httpStatus).toBe(503);
    expect(e.name).toBe('FiscalProviderError');
    const bare = new FiscalProviderError('x', false);
    expect(bare.errorCode).toBeUndefined();
    expect(bare.httpStatus).toBeUndefined();
  });
});

describe('isFiscalProviderError', () => {
  it('recognises an error from another copy of the class', async () => {
    const copyA = await import('./errors.js');
    vi.resetModules();
    const copyB = await import('./errors.js');
    const thrown = new copyB.FiscalProviderError('from B', true, 'X', 500);
    // The fixture must really hold two classes, or the guard below proves nothing.
    expect(copyA.FiscalProviderError).not.toBe(copyB.FiscalProviderError);
    expect(thrown instanceof copyA.FiscalProviderError).toBe(false);
    expect(copyA.isFiscalProviderError(thrown)).toBe(true);
  });

  it('rejects a plain Error, null and a look-alike without the brand', () => {
    const lookAlike = Object.assign(new Error('x'), { name: 'FiscalProviderError', retryable: true });
    expect(isFiscalProviderError(new Error('x'))).toBe(false);
    expect(isFiscalProviderError(null)).toBe(false);
    expect(isFiscalProviderError(undefined)).toBe(false);
    expect(isFiscalProviderError('FiscalProviderError')).toBe(false);
    expect(isFiscalProviderError(lookAlike)).toBe(false);
  });
});
