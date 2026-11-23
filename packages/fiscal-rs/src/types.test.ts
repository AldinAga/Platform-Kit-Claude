import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPLIANCE_MODE,
  FISCAL_COMPLIANCE_MODES,
  FISCAL_DOCUMENT_STATUSES,
  INVOICE_TYPES,
  PAYMENT_TYPES,
  TRANSACTION_TYPES,
} from './types.js';

// Independent oracle: the POS source from before it adopted this package. Every current POS
// checkout is post-adoption and fails the regexes below, so extract a snapshot to scratch:
//   git archive 6048219 apps/site-gateway/src/components/fiscal | tar -x -C <scratch>
// Set FISCAL_POS_ROOT to its root
// (the folder holding apps/site-gateway) to run the cross-check; it is a visible skip otherwise.
const POS_ROOT = process.env.FISCAL_POS_ROOT;
const POS_FISCAL_DIR = 'apps/site-gateway/src/components/fiscal';

function readPos(file: string): string {
  const path = resolve(POS_ROOT as string, POS_FISCAL_DIR, file);
  if (!existsSync(path)) throw new Error(`FISCAL_POS_ROOT is set but ${path} does not exist`);
  return readFileSync(path, 'utf8');
}

describe('constants', () => {
  it('constants list exactly the values POS accepts today', () => {
    expect([...INVOICE_TYPES]).toEqual(['Normal', 'Copy', 'Advance', 'Training', 'Proforma']);
    expect([...TRANSACTION_TYPES]).toEqual(['Sale', 'Refund']);
    expect([...PAYMENT_TYPES]).toEqual(['Cash', 'Card', 'WireTransfer', 'Check', 'Voucher', 'Other']);
    expect([...FISCAL_COMPLIANCE_MODES]).toEqual(['required', 'optional', 'disabled']);
    expect([...FISCAL_DOCUMENT_STATUSES]).toEqual(['pending', 'succeeded', 'failed_retryable', 'failed_terminal']);
  });

  it('DEFAULT_COMPLIANCE_MODE is required', () => {
    expect(DEFAULT_COMPLIANCE_MODE).toBe('required');
  });

  const crossCheck = POS_ROOT ? it : it.skip;
  crossCheck(POS_ROOT ? 'matches the lists in POS' : 'matches the lists in POS (skipped: FISCAL_POS_ROOT not set)', () => {
    const routes = readPos('fiscal-routes.ts');
    const service = readPos('fiscalization.service.ts');
    const quoted = (block: string) => [...block.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    const pick = (src: string, re: RegExp, what: string) => {
      const m = src.match(re);
      expect(m, `${what} found in POS`).not.toBeNull();
      return quoted(m![1]);
    };
    const sorted = (a: readonly string[]) => [...a].sort();

    expect(sorted(pick(routes, /const PAYMENT_TYPES = \[([^\]]*)\] as const/, 'PAYMENT_TYPES'))).toEqual(sorted(PAYMENT_TYPES));
    expect(sorted(pick(routes, /const FISCAL_COMPLIANCE_MODES = \[([^\]]*)\] as const/, 'FISCAL_COMPLIANCE_MODES'))).toEqual(
      sorted(FISCAL_COMPLIANCE_MODES),
    );
    expect(routes).toContain(`DEFAULT_COMPLIANCE_MODE: FiscalComplianceMode = '${DEFAULT_COMPLIANCE_MODE}'`);
    // The route schemas spell these as Type.Union([Type.Literal('x'), ...]).
    const unionRe = (field: string) =>
      new RegExp(String.raw`${field}: Type\.Optional\(\s*Type\.Union\(\[([\s\S]*?)\]\)`);
    const literals = (field: string) => pick(routes, unionRe(field), field);
    expect(sorted(literals('invoiceType'))).toEqual(sorted(INVOICE_TYPES));
    expect(sorted(literals('transactionType'))).toEqual(sorted(TRANSACTION_TYPES));
    expect(
      sorted(pick(service, /export type FiscalDocumentStatus =([^;]*);/, 'FiscalDocumentStatus')),
    ).toEqual(sorted(FISCAL_DOCUMENT_STATUSES));
  });
});
