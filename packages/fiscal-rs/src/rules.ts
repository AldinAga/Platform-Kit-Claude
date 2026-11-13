import type { InvoiceType, TransactionType } from './types.js';

export type CheckableInvoice = {
  totalAmountMinor: number;
  items: { totalAmountMinor: number }[];
  payments: { amountMinor: number }[];
  invoiceType?: InvoiceType;
  transactionType?: TransactionType;
  referentDocumentNumber?: string;
};

export type InvoiceCheckFailure =
  | { code: 'REFERENT_DOCUMENT_REQUIRED' }
  | { code: 'PAYMENTS_TOTAL_MISMATCH' | 'ITEMS_TOTAL_MISMATCH'; sumMinor: number; totalMinor: number };

/** A Refund or a Copy points at an original invoice, so it must name one. */
export function requiresReferentDocument(
  invoiceType?: InvoiceType,
  transactionType?: TransactionType,
): boolean {
  return transactionType === 'Refund' || invoiceType === 'Copy';
}

/** A Copy reprints an existing invoice, so it is the only type allowed more than once per order. */
export function isOncePerOrder(invoiceType: InvoiceType): boolean {
  return invoiceType !== 'Copy';
}

/**
 * The checks run in a fixed order -- referent, payments, items -- because callers report the
 * first failure. The referent check is falsy (an empty string counts as missing), as before.
 */
export function checkInvoiceInput(i: CheckableInvoice): InvoiceCheckFailure | null {
  if (requiresReferentDocument(i.invoiceType, i.transactionType) && !i.referentDocumentNumber) {
    return { code: 'REFERENT_DOCUMENT_REQUIRED' };
  }

  // A split bill reaches us as several tenders. If they do not add up to the invoice total the
  // PFR either refuses the receipt or signs one whose tenders contradict its own total (e.g. cash
  // change fiscalized as revenue) -- so refuse it before any document row or outbox event exists.
  const paymentsSumMinor = i.payments.reduce((sum, p) => sum + p.amountMinor, 0);
  if (paymentsSumMinor !== i.totalAmountMinor) {
    return {
      code: 'PAYMENTS_TOTAL_MISMATCH',
      sumMinor: paymentsSumMinor,
      totalMinor: i.totalAmountMinor,
    };
  }

  // The same rule for the item lines: a receipt whose lines add up to something other than its
  // total is inconsistent on its face. This caught the removed-item case, where the tenders
  // matched a stale total while the lines had already dropped the item.
  const itemsSumMinor = i.items.reduce((sum, it) => sum + it.totalAmountMinor, 0);
  if (itemsSumMinor !== i.totalAmountMinor) {
    return {
      code: 'ITEMS_TOTAL_MISMATCH',
      sumMinor: itemsSumMinor,
      totalMinor: i.totalAmountMinor,
    };
  }

  return null;
}
