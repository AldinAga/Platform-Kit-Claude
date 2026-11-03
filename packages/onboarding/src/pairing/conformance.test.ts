import { describe, expect, it } from 'vitest';
import { runGrantStoreConformance, type ConformanceHarness } from './conformance.js';
import type { ClaimFailure, Grant, GrantStore } from './grant.js';
import { hashCode } from './hash.js';
import { createMemoryGrantStore } from './memory-store.js';

describe('memory store passes conformance', () => {
  // Vitest runs without globals here, so hand over describe/it explicitly.
  runGrantStoreConformance(async () => createMemoryGrantStore(), { concurrency: true }, { describe, it });
});

/** Runs the suite with a collecting `it`, so a failing case is data here instead of a red test. */
async function failuresOf(make: () => Promise<ConformanceHarness>, concurrency: boolean): Promise<string[]> {
  const cases: { name: string; fn: () => Promise<void> | void }[] = [];
  runGrantStoreConformance(make, { concurrency }, {
    describe: (_name, fn) => fn(),
    it: (name, fn) => {
      cases.push({ name, fn });
    },
  });
  const failed: string[] = [];
  for (const c of cases) {
    try {
      await c.fn();
    } catch {
      failed.push(c.name);
    }
  }
  expect(cases.length).toBeGreaterThan(0);
  return failed;
}

describe('the conformance suite detects broken stores', () => {
  it('fails a store that marks the grant claimed even on tenant_mismatch', async () => {
    const failed = await failuresOf(async () => {
      const h = createMemoryGrantStore();
      const broken: GrantStore = {
        async claim(codeHash, by, now, opts) {
          // Claims first, checks the tenant afterwards: the exact read-then-write mistake.
          const r = await h.store.claim(codeHash, by, now);
          if (r.ok && opts?.expectedTenantId && r.grant.tenantId !== opts.expectedTenantId) {
            return { ok: false, reason: 'tenant_mismatch' };
          }
          return r;
        },
      };
      return { ...h, store: broken };
    }, false);
    expect(failed).toContain('tenant_mismatch leaves the grant claimable');
  });

  it('fails a store that modifies the grant on a failed claim', async () => {
    const failed = await failuresOf(async () => {
      const h = createMemoryGrantStore();
      const known = new Map<string, { id: string; code: string }>();
      return {
        ...h,
        async seed(g) {
          await h.seed(g);
          known.set(hashCode(g.code), { id: g.id!, code: g.code });
        },
        store: {
          async claim(codeHash, by, now, opts) {
            const r = await h.store.claim(codeHash, by, now, opts);
            const k = known.get(codeHash);
            if (!r.ok && r.reason === 'expired' && k) {
              // Side effect on failure: re-seeds the grant with a tampered display name.
              await h.seed({ ...(await h.read(k.id)), code: k.code, displayName: 'tampered' });
            }
            return r;
          },
        },
      };
    }, false);
    expect(failed).toContain('expired claim fails with expired and leaves claimedAt null');
  });

  it('registers the race case as a passing opt-out when the runner has no it.skip', async () => {
    const failed = await failuresOf(async () => createMemoryGrantStore(), false);
    expect(failed).toEqual([]);
  });

  it('fails a store where both concurrent claims win', async () => {
    const failed = await failuresOf(async () => {
      const grants = new Map<string, Grant>();
      const store: GrantStore = {
        async claim(codeHash, _by, now) {
          const g = [...grants.values()].find((x) => (x as Grant & { h: string }).h === codeHash);
          if (!g) return { ok: false, reason: 'not_found' as ClaimFailure };
          if (g.claimedAt) return { ok: false, reason: 'used' };
          await Promise.resolve(); // yields between the check and the write
          g.claimedAt = now;
          g.claimedDeviceId = 'dev';
          return { ok: true, grant: { ...g } };
        },
      };
      return {
        store,
        async seed(g) {
          const full = {
            id: `g${grants.size}`, tenantId: 't1', locationId: null, productKey: 'pos', deviceType: 'terminal',
            authority: { kind: 'cloud' }, stationId: null, displayName: null,
            expiresAt: new Date('2099-01-01T00:00:00Z'), claimedAt: null, claimedDeviceId: null,
            ...g, h: hashCode(g.code),
          };
          grants.set(full.id, full as Grant);
        },
        async read(id) {
          return grants.get(id)!;
        },
      };
    }, true);
    expect(failed).toContain('exactly one of two concurrent claims wins');
  });
});
