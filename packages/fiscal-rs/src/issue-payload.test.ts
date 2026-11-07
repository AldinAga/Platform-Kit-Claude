import { describe, expect, it } from 'vitest';
import { loadVectors } from '../test/vectors.js';
import { parseIssuePayload, serializeIssuePayload, type IssuePayload } from './issue-payload.js';

interface RequestCase {
  name: string;
  payload: IssuePayload;
  storedPayload: string;
}
interface StoredCase {
  name: string;
  raw: string | null;
  usable: boolean;
}

const requests = () => loadVectors().requests as unknown as RequestCase[];
const stored = () => loadVectors().storedPayloads as unknown as StoredCase[];

describe('issue payload codec', () => {
  it('serializeIssuePayload reproduces every recorded storedPayload byte for byte', () => {
    expect(requests().length).toBeGreaterThanOrEqual(8);
    for (const c of requests()) {
      expect(serializeIssuePayload(c.payload), c.name).toBe(c.storedPayload);
    }
  });

  it('parseIssuePayload accepts exactly the usable storedPayloads', () => {
    const cases = stored();
    expect(cases.length).toBeGreaterThanOrEqual(6);
    expect(cases.filter((c) => c.usable).length).toBeGreaterThanOrEqual(1);
    expect(cases.filter((c) => !c.usable).length).toBeGreaterThanOrEqual(5);
    for (const c of cases) {
      expect(parseIssuePayload(c.raw) !== null, c.name).toBe(c.usable);
    }
  });

  it('parseIssuePayload(serializeIssuePayload(p)) round-trips every request payload', () => {
    for (const c of requests()) {
      expect(parseIssuePayload(serializeIssuePayload(c.payload)), c.name).toEqual(c.payload);
    }
  });

  it('serializeIssuePayload keeps the key order and drops undefined fields', () => {
    const p: IssuePayload = {
      referentDocumentDT: 'dt',
      cashier: 'Ana',
      payments: [{ amountMinor: 1, paymentType: 'Cash' }],
      items: [{ name: 'x', taxLabel: 'A', totalAmountMinor: 1, unitPriceMinor: 1, quantity: 1 }],
    };
    expect(Object.keys(JSON.parse(serializeIssuePayload(p)))).toEqual([
      'items',
      'payments',
      'cashier',
      'referentDocumentDT',
    ]);
    const bare = serializeIssuePayload({ ...p, cashier: undefined, referentDocumentDT: undefined });
    expect(Object.keys(JSON.parse(bare))).toEqual(['items', 'payments']);
  });
});
