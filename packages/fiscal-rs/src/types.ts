/**
 * Types for the Serbian eFiskalizacija PFR/ESIR local HTTP JSON API.
 *
 * Field names and shapes are taken from the publicly documented PFR/ESIR integrator API
 * (verified request/response examples), not guessed. See
 * docs/superpowers/specs/2026-08-17-fiscalization-design.md in the POS repository for the source
 * grounding and the explicit "not production-certified" caveat -- this is a dev-safe integration
 * layer, not a substitute for real certification.
 */

// The value lists are the source of truth; the types derive from them so a list and its type
// cannot drift apart.
export const INVOICE_TYPES = ['Normal', 'Copy', 'Advance', 'Training', 'Proforma'] as const;
export const TRANSACTION_TYPES = ['Sale', 'Refund'] as const;
export const PAYMENT_TYPES = ['Cash', 'Card', 'WireTransfer', 'Check', 'Voucher', 'Other'] as const;

export type InvoiceType = (typeof INVOICE_TYPES)[number];
export type TransactionType = (typeof TRANSACTION_TYPES)[number];
export type PaymentType = (typeof PAYMENT_TYPES)[number];

/**
 * `fiscal_compliance_mode` governs what happens when fiscal issuance is unavailable at checkout:
 * `required`  -- fiscalization is legally mandatory for this location; checkout must fail
 *                closed (block payment/order-close) when fiscal issuance genuinely fails.
 * `optional`  -- best-effort, auto-continue banner.
 * `disabled`  -- fiscalization is not used at this location at all.
 */
export const FISCAL_COMPLIANCE_MODES = ['required', 'optional', 'disabled'] as const;
export type FiscalComplianceMode = (typeof FISCAL_COMPLIANCE_MODES)[number];

/**
 * FAIL-CLOSED DEFAULT. A location that never registered a profile, or registered one without
 * naming a mode, is treated as `required`: fiscalization is a legal obligation and "we never
 * configured it" must block a terminal fiscal failure, not wave the sale through.
 */
export const DEFAULT_COMPLIANCE_MODE: FiscalComplianceMode = 'required';

export const FISCAL_DOCUMENT_STATUSES = [
  'pending',
  'succeeded',
  'failed_retryable',
  'failed_terminal',
] as const;
export type FiscalDocumentStatus = (typeof FISCAL_DOCUMENT_STATUSES)[number];

export interface FiscalInvoiceItem {
  name: string;
  /** Tax rate labels (e.g. "Ђ", "Е"). Assigned per-business by the tax admin -- never hardcoded. */
  labels: string[];
  totalAmount: number;
  unitPrice: number;
  quantity: number;
}

export interface FiscalPayment {
  amount: number;
  paymentType: PaymentType;
}

export interface FiscalInvoiceRequest {
  /** 32-hex-char idempotency key, sent as the PFR `RequestId` header. */
  requestId: string;
  invoiceType: InvoiceType;
  transactionType: TransactionType;
  items: FiscalInvoiceItem[];
  payment: FiscalPayment[];
  cashier?: string;
  buyerId?: string;
  /** Original invoice number this one refers to. Required for Copy/Refund. */
  referentDocumentNumber?: string;
  referentDocumentDT?: string;
}

export interface FiscalTaxItem {
  label: string;
  categoryName: string;
  rate: number;
  amount: number;
}

export interface FiscalInvoiceResult {
  invoiceNumber: string;
  verificationUrl: string;
  qrCodeBase64: string;
  signature: string;
  taxItems: FiscalTaxItem[];
  /** The only content legally allowed to be printed as the customer's fiscal receipt. */
  invoiceImageBase64: string | null;
  sdcDateTime: string;
  totalAmount: number;
}

/** Where a provider sends the request. The caller resolves the key; the package never reads env. */
export interface PfrEndpoint {
  baseUrl: string | null;
  apiKey: string | undefined;
}

export interface FiscalProvider {
  issueInvoice(endpoint: PfrEndpoint, request: FiscalInvoiceRequest): Promise<FiscalInvoiceResult>;
}
