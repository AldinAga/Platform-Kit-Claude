import { describe, expect, it } from 'vitest';
import { loadVectors } from '../test/vectors.js';
import type { IssuePayload } from './issue-payload.js';
import { buildInvoiceRequest, type InvoiceHeader } from './request.js';

interface RequestCase {
  name: string;
  header: InvoiceHeader;
  payload: IssuePayload;
  request: unknown;
}

describe('buildInvoiceRequest', () => {
  it('buildInvoiceRequest yields the recorded request for every requests vector', () => {
    const cases = loadVectors().requests as unknown as RequestCase[];
    expect(cases.length).toBeGreaterThanOrEqual(8);
    for (const c of cases) {
      expect(buildInvoiceRequest(c.header, c.payload), c.name).toEqual(c.request);
    }
  });

  it('a null referent number becomes an absent key, not null', () => {
    const c = (loadVectors().requests as unknown as RequestCase[])[0];
    const built = buildInvoiceRequest({ ...c.header, referentDocumentNumber: null }, c.payload);
    expect(built.referentDocumentNumber).toBeUndefined();
  });
});
