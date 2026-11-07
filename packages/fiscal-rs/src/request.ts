import { minorToPfrAmount } from './amounts.js';
import type { IssuePayload } from './issue-payload.js';
import type { FiscalInvoiceRequest, InvoiceType, TransactionType } from './types.js';

/** The columns of the document row that the request is built from. */
export interface InvoiceHeader {
  requestId: string;
  invoiceType: InvoiceType;
  transactionType: TransactionType;
  referentDocumentNumber: string | null;
}

/**
 * Builds the PFR invoice request from the document header plus its persisted payload. Because the
 * payload is written in the same INSERT that creates the document, a retry picked up after a
 * process restart rebuilds the SAME request -- the real item breakdown and the real payment types.
 *
 * There is deliberately NO synthetic fallback: an earlier version fabricated a single line item
 * named `Order <id>` with a hardcoded `Cash` payment type, which silently reported a wrong payment
 * method and a wrong (differently-taxed) item breakdown to the tax authority. Callers must handle
 * a missing payload by failing the document.
 */
export function buildInvoiceRequest(h: InvoiceHeader, p: IssuePayload): FiscalInvoiceRequest {
  return {
    requestId: h.requestId,
    invoiceType: h.invoiceType,
    transactionType: h.transactionType,
    cashier: p.cashier,
    referentDocumentNumber: h.referentDocumentNumber ?? undefined,
    referentDocumentDT: p.referentDocumentDT,
    items: p.items.map((item) => ({
      name: item.name,
      labels: [item.taxLabel],
      totalAmount: minorToPfrAmount(item.totalAmountMinor),
      unitPrice: minorToPfrAmount(item.unitPriceMinor),
      quantity: item.quantity,
    })),
    payment: p.payments.map((pay) => ({
      amount: minorToPfrAmount(pay.amountMinor),
      paymentType: pay.paymentType,
    })),
  };
}
