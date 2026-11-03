import { randomUUID } from 'node:crypto';
import type { AuthorityRef, ClaimOptions, Grant, GrantStore } from './grant.js';
import { hashCode } from './hash.js';
import { DEFAULT_TTL_MS } from './codes.js';
import type { ConformanceHarness, ConformanceIds } from './conformance.js';

/** Plain strings are enough here: the in-memory store has no column types or foreign keys. */
export const MEMORY_IDS: ConformanceIds = {
  tenantId: 'tenant-1',
  otherTenantId: 'tenant-2',
  gatewayId: 'gw-1',
  otherGatewayId: 'gw-2',
  claimedDeviceId: 'dev-0',
  grantId: (i) => 'g' + i,
};

function sameAuthority(a: AuthorityRef, b: AuthorityRef): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === 'cloud' || (b.kind === 'local' && a.deviceId === b.deviceId);
}

/**
 * Reference store for tests only; deliberately not exported from the package entries. The whole
 * claim runs synchronously (no await between the checks and the write), which is this store's
 * equivalent of a single conditional UPDATE.
 */
export function createMemoryGrantStore<Extra extends object = {}>(
  opts: {
    newDeviceId?: () => string;
    /** A product predicate over the grant and the claim options; false answers refused. */
    allows?: (g: Grant, o: ClaimOptions<Extra> | undefined) => boolean;
  } = {},
): ConformanceHarness & { store: GrantStore<Extra> } {
  const newDeviceId = opts.newDeviceId ?? randomUUID;
  const grants = new Map<string, Grant>();
  const byHash = new Map<string, string>();

  const store: GrantStore<Extra> = {
    async claim(codeHash, by, now, o) {
      const id = byHash.get(codeHash);
      const g = id === undefined ? undefined : grants.get(id);
      if (!g) return { ok: false, reason: 'not_found' };
      if (g.claimedAt) return { ok: false, reason: 'used' };
      if (g.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' };
      if (!sameAuthority(g.authority, by)) return { ok: false, reason: 'wrong_authority' };
      if (o?.expectedTenantId !== undefined && o.expectedTenantId !== g.tenantId) {
        return { ok: false, reason: 'tenant_mismatch' };
      }
      // Last, so a product predicate never masks a base-contract reason.
      if (opts.allows && !opts.allows(g, o)) return { ok: false, reason: 'refused' };
      g.claimedAt = now;
      g.claimedDeviceId = newDeviceId();
      return { ok: true, grant: { ...g } };
    },
  };

  return {
    store,
    ids: MEMORY_IDS,
    async seed({ code, ...rest }) {
      const grant: Grant = {
        id: randomUUID(),
        tenantId: 'tenant-1',
        locationId: null,
        productKey: 'pos',
        deviceType: 'terminal',
        authority: { kind: 'cloud' },
        stationId: null,
        displayName: null,
        expiresAt: new Date(Date.now() + DEFAULT_TTL_MS),
        claimedAt: null,
        claimedDeviceId: null,
        ...rest,
      };
      grants.set(grant.id, grant);
      byHash.set(hashCode(code), grant.id);
    },
    async read(id) {
      const g = grants.get(id);
      if (!g) throw new Error(`no grant ${id}`);
      return { ...g };
    },
  };
}
