import type { PaymentType } from './types.js';

export interface IssueItemInput {
  name: string;
  /** Serbia currently taxes each item at a single rate, hence a single label. */
  taxLabel: string;
  totalAmountMinor: number;
  unitPriceMinor: number;
  quantity: number;
}

export interface IssuePaymentInput {
  amountMinor: number;
  paymentType: PaymentType;
}

/**
 * The subset of an issue request needed to rebuild a faithful PFR request, persisted on the
 * document row. Everything else on the request is derivable from the row itself. The field names
 * are frozen: stored rows already use them.
 */
export interface IssuePayload {
  items: IssueItemInput[];
  payments: IssuePaymentInput[];
  cashier?: string;
  referentDocumentDT?: string;
}

/**
 * Persisted in the SAME statement that creates the document: a crash between the two would leave
 * a pending document that can never be faithfully retried. Key order is part of the stored
 * format; `undefined` fields are dropped by JSON.stringify.
 */
export function serializeIssuePayload(p: IssuePayload): string {
  return JSON.stringify({
    items: p.items,
    payments: p.payments,
    cashier: p.cashier,
    referentDocumentDT: p.referentDocumentDT,
  } satisfies IssuePayload);
}

/**
 * Reads back a stored payload. Returns null for rows created before the payload existed (or with
 * unparseable JSON) -- those cannot be faithfully retried and must fail loudly rather than be
 * reconstructed by guesswork.
 */
export function parseIssuePayload(raw: string | null): IssuePayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as IssuePayload;
    if (!Array.isArray(parsed.items) || !Array.isArray(parsed.payments)) return null;
    if (parsed.items.length === 0 || parsed.payments.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}
