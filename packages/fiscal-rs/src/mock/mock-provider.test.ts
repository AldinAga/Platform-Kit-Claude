import { describe, expect, it } from 'vitest';
import { loadVectors } from '../../test/vectors.js';
import type { FiscalInvoiceRequest, FiscalInvoiceResult } from '../types.js';
import { MockFiscalProvider } from './index.js';

interface MockCase {
  name: string;
  requestId: string;
  request: FiscalInvoiceRequest;
  expected: Omit<FiscalInvoiceResult, 'signature' | 'sdcDateTime'>;
}

const cases = loadVectors().mock as unknown as MockCase[];
// The mock ignores the endpoint, so a deliberately empty one proves it.
const noEndpoint = { baseUrl: null, apiKey: undefined };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('MockFiscalProvider', () => {
  it('returns the recorded fields for every mock vector', async () => {
    expect(cases.length).toBeGreaterThanOrEqual(3);
    for (const c of cases) {
      const before = Date.now();
      const { signature, sdcDateTime, ...rest } = await new MockFiscalProvider().issueInvoice(
        noEndpoint,
        c.request,
      );
      // Signature and time are generated per call; the vectors record everything else.
      expect(rest, c.name).toEqual(c.expected);
      expect(signature, c.name).toMatch(UUID);
      const at = Date.parse(sdcDateTime);
      expect(at, c.name).toBeGreaterThanOrEqual(before);
      expect(at, c.name).toBeLessThanOrEqual(Date.now());
    }
  });

  it('signs each call with a fresh uuid', async () => {
    const provider = new MockFiscalProvider();
    const request = cases[0].request;
    const signatures = new Set<string>();
    for (let i = 0; i < 5; i++) signatures.add((await provider.issueInvoice(noEndpoint, request)).signature);
    expect(signatures.size).toBe(5);
  });

  it('marks every invoice number MOCK- so it can never pass as a real receipt', async () => {
    for (const c of cases) {
      const result = await new MockFiscalProvider().issueInvoice(noEndpoint, c.request);
      expect(result.invoiceNumber, c.name).toBe(`MOCK-${c.requestId}`);
      expect(result.invoiceNumber.startsWith('MOCK-'), c.name).toBe(true);
    }
    // The prefix must not depend on the request: an unusual id still gets it.
    const odd = await new MockFiscalProvider().issueInvoice(noEndpoint, {
      ...cases[0].request,
      requestId: 'z'.repeat(32),
    });
    expect(odd.invoiceNumber.startsWith('MOCK-')).toBe(true);
  });
});
