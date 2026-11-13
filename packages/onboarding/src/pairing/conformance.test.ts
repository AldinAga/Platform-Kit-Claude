import { describe, expect, it } from 'vitest';
import { runGrantStoreConformance, type ConformanceHarness } from './conformance.js';
import type { AuthorityRef, ClaimFailure, Grant, GrantStore } from './grant.js';
import { hashCode } from './hash.js';
import { createMemoryGrantStore, MEMORY_IDS } from './memory-store.js';

describe('memory store passes conformance', () => {
  // Vitest runs without globals here, so hand over describe/it explicitly.
  runGrantStoreConformance(async () => createMemoryGrantStore(), { concurrency: true }, { describe, it });
});

/**
 * A product store with its own claim predicate, shaped like POS binding a claim to a gateway
 * announcement. The predicate sits in the same synchronous decision as the base checks.
 */
type AnnounceExtra = { announceId?: string };
const announceBoundStore = (boundTo: string) =>
  createMemoryGrantStore<AnnounceExtra>({
    // Absent means no extra condition, so the base conformance run below is unaffected.
    allows: (_g, o) => o?.announceId === undefined || o.announceId === boundTo,
  });

describe('a store with product-specific claim options', () => {
  // A GrantStore<Extra> is accepted by the suite as it is: the suite exercises the base contract.
  runGrantStoreConformance(async () => announceBoundStore('ann-1'), { concurrency: true }, { describe, it });

  it('answers refused for its own predicate and modifies nothing', async () => {
    const h = announceBoundStore('ann-1');
    await h.seed({ id: 'g0', tenantId: 'tenant-1', code: 'K7QM3XPA', expiresAt: new Date('2099-01-01T00:00:00Z') });
    const before = await h.read('g0');
    const now = new Date('2026-01-01T00:00:00Z');
    expect(await h.store.claim(hashCode('K7QM3XPA'), { kind: 'cloud' }, now, { announceId: 'ann-2' })).toEqual({
      ok: false,
      reason: 'refused',
    });
    expect(await h.read('g0')).toEqual(before);
    expect((await h.store.claim(hashCode('K7QM3XPA'), { kind: 'cloud' }, now, { announceId: 'ann-1' })).ok).toBe(true);
  });
});

/** Runs the suite with a collecting `it`, so a failing case is data here instead of a red test. */
async function failuresOf(
  make: () => Promise<ConformanceHarness>,
  concurrency: boolean,
  registered: string[] = [],
): Promise<string[]> {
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
  registered.push(...cases.map((c) => c.name));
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

  it('uses only the ids the adopter supplied', async () => {
    // A Postgres store with uuid and foreign-key columns rejects any id it did not create (22P02 or
    // 23503) before the claim logic runs, so a single hardcoded id would turn a contract answer into
    // a driver error. Distinctive values make any id the suite invents stand out.
    const ids = {
      tenantId: 'fx-tenant-a',
      otherTenantId: 'fx-tenant-b',
      gatewayId: 'fx-gateway-a',
      otherGatewayId: 'fx-gateway-b',
      claimedDeviceId: 'fx-device-0',
      grantId: (i: number) => `fx-grant-${i}`,
    };
    const allowed = new Set([ids.tenantId, ids.otherTenantId, ids.gatewayId, ids.otherGatewayId, ids.claimedDeviceId]);
    const isFixture = (v: string) => allowed.has(v) || /^fx-grant-\d+$/.test(v);
    const seen: string[] = [];
    const note = (v: string | null | undefined) => {
      if (typeof v === 'string') seen.push(v);
    };
    const authorityId = (a: AuthorityRef | undefined) => (a?.kind === 'local' ? a.deviceId : undefined);

    await failuresOf(async () => {
      const h = createMemoryGrantStore();
      return {
        ...h,
        ids,
        async seed(g) {
          // The suite must name the id and tenant itself: an adopter's seed has no safe default.
          seen.push(g.id ?? '<missing id>', g.tenantId ?? '<missing tenantId>');
          note(authorityId(g.authority));
          note(g.claimedDeviceId);
          await h.seed(g);
        },
        async read(id) {
          note(id);
          return h.read(id);
        },
        store: {
          async claim(codeHash, by, now, opts) {
            note(authorityId(by));
            note(opts?.expectedTenantId);
            return h.store.claim(codeHash, by, now, opts);
          },
        },
      };
    }, true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((v) => !isFixture(v))).toEqual([]);
    // Every fixture field is exercised, so a renamed field cannot silently fall out of use.
    for (const v of allowed) expect(seen).toContain(v);
  });

  it('registers the race case as a passing opt-out when the runner has no it.skip', async () => {
    const names: string[] = [];
    const failed = await failuresOf(async () => createMemoryGrantStore(), false, names);
    expect(failed).toEqual([]);
    // Without this the case could vanish silently and the empty failure list would still pass.
    expect(names).toContain('exactly one of two concurrent claims wins (skipped: concurrency opted out)');
    expect(names).not.toContain('exactly one of two concurrent claims wins');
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
        ids: MEMORY_IDS,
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
