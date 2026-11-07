import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMPLIANCE_MODE,
  FISCAL_COMPLIANCE_MODES,
  FISCAL_DOCUMENT_STATUSES,
  INVOICE_TYPES,
  PAYMENT_TYPES,
  TRANSACTION_TYPES,
} from './types.js';

// Where the POS worktree that recorded the vectors lives on this machine; the cross-check below
// is skipped on a machine without it, the literal test always runs.
const POS_ROUTES =
  'D:/Claude/Ugostiteljski POS/repo/.claude/worktrees/fiscal-rs/apps/site-gateway/src/components/fiscal/fiscal-routes.ts';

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

  it.skipIf(!existsSync(POS_ROUTES))('matches the lists in POS fiscal-routes.ts', () => {
    const src = readFileSync(POS_ROUTES, 'utf8');
    const list = (name: string) => {
      const m = src.match(new RegExp(`const ${name} = \\[([^\\]]*)\\] as const`));
      expect(m, `${name} found in POS`).not.toBeNull();
      return [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    };
    expect(list('PAYMENT_TYPES')).toEqual([...PAYMENT_TYPES]);
    expect(list('FISCAL_COMPLIANCE_MODES')).toEqual([...FISCAL_COMPLIANCE_MODES]);
    expect(src).toMatch(/DEFAULT_COMPLIANCE_MODE: FiscalComplianceMode = 'required'/);
    const literals = [...src.matchAll(/Type\.Literal\('([A-Za-z]+)'\)/g)].map((x) => x[1]);
    for (const v of [...INVOICE_TYPES, ...TRANSACTION_TYPES]) expect(literals).toContain(v);
  });
});
