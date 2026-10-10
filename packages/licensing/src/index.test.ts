import { describe, expect, it } from 'vitest';
import * as api from './index.js';

// I2: signPayload signs any object, so exporting it would let a caller sign a
// payload that skipped the type discriminator and the issue-time validation.
describe('public API', () => {
  it('does not export the unvalidated signPayload', () => {
    expect('signPayload' in api).toBe(false);
  });
  it('exports derivePublicKey', () => {
    expect(typeof api.derivePublicKey).toBe('function');
  });
});
