import { describe, expect, it } from 'vitest';
import { INVOICE_TYPES } from './types.js';
import { loadVectors } from '../test/vectors.js';
import {
  checkInvoiceInput,
  isOncePerOrder,
  requiresReferentDocument,
  type CheckableInvoice,
  type InvoiceCheckFailure,
} from './rules.js';

interface ValidationCase {
  name: string;
  input: CheckableInvoice;
  expected: InvoiceCheckFailure | null;
}

describe('rules', () => {
  it('checkInvoiceInput returns the recorded failure for every validation vector', () => {
    const cases = loadVectors().validation as unknown as ValidationCase[];
    expect(cases.length).toBeGreaterThanOrEqual(7);
    expect(cases.filter((c) => c.expected === null).length).toBeGreaterThanOrEqual(1);
    for (const c of cases) {
      expect(checkInvoiceInput(c.input), c.name).toEqual(c.expected);
    }
  });

  it('checkInvoiceInput reports the referent before a sum mismatch', () => {
    const bothFaults: CheckableInvoice = {
      transactionType: 'Refund',
      totalAmountMinor: 10000,
      items: [{ totalAmountMinor: 4000 }],
      payments: [{ amountMinor: 12000 }],
    };
    expect(checkInvoiceInput(bothFaults)).toEqual({ code: 'REFERENT_DOCUMENT_REQUIRED' });
  });

  it('checkInvoiceInput reports the payments before an items mismatch', () => {
    const bothFaults: CheckableInvoice = {
      totalAmountMinor: 10000,
      items: [{ totalAmountMinor: 4000 }],
      payments: [{ amountMinor: 12000 }],
    };
    expect(checkInvoiceInput(bothFaults)).toEqual({
      code: 'PAYMENTS_TOTAL_MISMATCH',
      sumMinor: 12000,
      totalMinor: 10000,
    });
  });

  it('requiresReferentDocument is true for a Refund or a Copy only', () => {
    expect(requiresReferentDocument(undefined, 'Refund')).toBe(true);
    expect(requiresReferentDocument('Copy', undefined)).toBe(true);
    expect(requiresReferentDocument('Copy', 'Sale')).toBe(true);
    expect(requiresReferentDocument('Normal', 'Sale')).toBe(false);
    expect(requiresReferentDocument()).toBe(false);
  });

  it('isOncePerOrder is false only for Copy', () => {
    expect(INVOICE_TYPES.filter((t) => !isOncePerOrder(t))).toEqual(['Copy']);
  });
});
