/**
 * Real PFR/ESIR client, implementing the local HTTP JSON API documented by PFR/ESIR
 * integrators (verified request/response shapes -- see
 * docs/superpowers/specs/2026-08-17-fiscalization-design.md in the POS repository). Talks to the
 * security element's own local HTTP server (typically http://127.0.0.1:<port> on the restaurant's
 * network), never to a cloud endpoint directly.
 *
 * NOT production-certified: this has never been run against a real Poreska uprava sandbox or
 * a real certified L-PFR/V-PFR product. Going live requires that hardware/software
 * certification and a real per-device API key -- neither exists in this environment.
 */

import { FiscalProviderError } from '../errors.js';
import type {
  FiscalInvoiceRequest,
  FiscalInvoiceResult,
  FiscalProvider,
  FiscalTaxItem,
  PfrEndpoint,
} from '../types.js';

export type FetchLike = typeof fetch;

export interface PfrHttpProviderOptions {
  timeoutMs?: number;
  fetchFn?: FetchLike;
}

export class PfrHttpProvider implements FiscalProvider {
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike;

  constructor(options: PfrHttpProviderOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async issueInvoice(
    endpoint: PfrEndpoint,
    request: FiscalInvoiceRequest
  ): Promise<FiscalInvoiceResult> {
    // The package never reads the environment: the caller resolves the API key (POS keeps only
    // the NAME of an environment variable in its database) and hands it in. The key goes into
    // the Authorization header and nowhere else -- never into a message or a result.
    const apiKey = endpoint.apiKey;
    // Trim padding first, then drop trailing slashes (they would give //api/invoices).
    const baseUrl = endpoint.baseUrl?.trim().replace(/\/+$/, '');

    // A set baseUrl with no address left ("/", "  ", "/ /") is a mistyped setting, not an unset one.
    // It gets its own message, and wins over a missing apiKey, so the person reading the failure
    // reason knows which field to fix. The message never echoes the value.
    if (endpoint.baseUrl && !endpoint.baseUrl.replace(/[/\s]/g, '')) {
      throw new FiscalProviderError(
        'PFR endpoint baseUrl has no address; set it to the PFR device URL',
        false,
        'PROFILE_INCOMPLETE'
      );
    }

    if (!baseUrl || !apiKey) {
      throw new FiscalProviderError(
        'PFR endpoint is missing baseUrl or apiKey',
        false,
        'PROFILE_INCOMPLETE'
      );
    }

    const body = {
      invoiceRequest: {
        invoiceType: request.invoiceType,
        transactionType: request.transactionType,
        ...(request.referentDocumentNumber
          ? { referentDocumentNumber: request.referentDocumentNumber }
          : {}),
        ...(request.referentDocumentDT ? { referentDocumentDT: request.referentDocumentDT } : {}),
        ...(request.buyerId ? { buyerId: request.buyerId } : {}),
        payment: request.payment.map((p) => ({ amount: p.amount, paymentType: p.paymentType })),
        items: request.items.map((item) => ({
          name: item.name,
          labels: item.labels,
          totalAmount: item.totalAmount,
          unitPrice: item.unitPrice,
          quantity: item.quantity,
        })),
        ...(request.cashier ? { cashier: request.cashier } : {}),
      },
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchFn(`${baseUrl}/api/invoices`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          RequestId: request.requestId,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      // Network failure / timeout / connection refused (e.g. ESIR agent not running) --
      // always safe to retry with the same requestId.
      const message =
        error instanceof Error ? error.message : 'Unknown fiscal provider network error';
      throw new FiscalProviderError(message, true, 'NETWORK_ERROR');
    } finally {
      clearTimeout(timeout);
    }

    if (response.status === 204) {
      throw new FiscalProviderError(
        'PFR returned 204 No Content for invoice issuance',
        true,
        'EMPTY_RESPONSE',
        204
      );
    }

    let payload: any;
    try {
      payload = await response.json();
    } catch {
      throw new FiscalProviderError(
        'PFR response was not valid JSON',
        response.status >= 500,
        'INVALID_RESPONSE_BODY',
        response.status
      );
    }

    if (!response.ok) {
      // 4xx (bad request/validation) is not retryable -- the same payload will fail again.
      // 5xx (element/backend failure) is retryable.
      const retryable = response.status >= 500;
      const message =
        typeof payload?.messages === 'string'
          ? payload.messages
          : `PFR returned HTTP ${response.status}`;
      throw new FiscalProviderError(
        message,
        retryable,
        payload?.errorCode ?? String(response.status),
        response.status
      );
    }

    // A 2xx without an invoice number is not a success. The device may have signed, so a blind
    // retry is unsafe: terminal, and a later supervisor retry reuses the same RequestId.
    if (
      typeof payload !== 'object' ||
      payload === null ||
      typeof payload.invoiceNumber !== 'string' ||
      payload.invoiceNumber.trim().length === 0
    ) {
      throw new FiscalProviderError(
        'PFR answered 2xx without an invoice number',
        false,
        'INVALID_RESPONSE_BODY',
        response.status
      );
    }

    const taxItems: FiscalTaxItem[] = Array.isArray(payload.taxItems)
      ? payload.taxItems.map((t: any) => ({
          label: t.label,
          categoryName: t.categoryName,
          rate: t.rate,
          amount: t.amount,
        }))
      : [];

    return {
      invoiceNumber: payload.invoiceNumber,
      verificationUrl: payload.verificationUrl,
      qrCodeBase64: payload.verificationQRCode,
      signature: payload.signature,
      taxItems,
      // journal is intentionally never surfaced here -- it must never be printed.
      invoiceImageBase64: payload.invoiceImagePngBase64 ?? payload.invoiceImageHtml ?? null,
      sdcDateTime: payload.sdcDateTime,
      totalAmount: payload.totalAmount,
    };
  }
}
