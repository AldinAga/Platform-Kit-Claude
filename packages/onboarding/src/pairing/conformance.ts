import assert from 'node:assert/strict';
import type { AuthorityRef, Grant, GrantStore } from './grant.js';
import { hashCode } from './hash.js';

/**
 * Ids the suite uses, supplied by the implementation because only it knows what its database
 * accepts. A store with uuid and foreign-key columns rejects an invented id with a driver error
 * (Postgres 22P02 or 23503) before its claim logic runs, which would hide the contract answer.
 * Every value MUST be valid in the implementation's database and satisfy its foreign keys, so
 * `make()` creates the rows they point to (two tenants, two gateway devices, one device for an
 * already-claimed grant) before returning them.
 */
export interface ConformanceIds {
  /** Tenant every seeded grant belongs to. */
  tenantId: string;
  /** A second existing tenant, used as a wrong `expectedTenantId`. */
  otherTenantId: string;
  /** Gateway device a local grant is issued for (the grant's authority). */
  gatewayId: string;
  /** A second existing gateway device, used as a foreign local authority. */
  otherGatewayId: string;
  /** Existing device recorded on a grant seeded as already claimed. */
  claimedDeviceId: string;
  /**
   * Id for the i-th grant seeded into one harness. MUST be stable for a given i and distinct
   * across i; the suite seeds at most 25 grants (i = 0..24) into one harness.
   */
  grantId(i: number): string;
}

/** What an implementation hands the suite: its store, its fixture ids and two test-only doors into its data. */
export interface ConformanceHarness {
  store: GrantStore;
  ids: ConformanceIds;
  /**
   * Inserts a grant; the implementation hashes `code` with hashCode, as production does. The
   * suite always passes `id`, `tenantId` and `expiresAt`; the store fills the rest with defaults.
   */
  seed(g: Partial<Grant> & { code: string }): Promise<void>;
  /** Returns the stored grant, so tests can assert that a failed claim changed nothing. */
  read(id: string): Promise<Grant>;
}

type ItFn = ((name: string, fn: () => Promise<void> | void) => void) & {
  skip?: (name: string, fn: () => Promise<void> | void) => void;
};

interface TestApi {
  describe(name: string, fn: () => void): void;
  it: ItFn;
}

const NOW = new Date('2026-01-01T12:00:00.000Z');
const IN_10_MIN = new Date(NOW.getTime() + 10 * 60 * 1000);
const CLOUD: AuthorityRef = { kind: 'cloud' };
const local = (deviceId: string): AuthorityRef => ({ kind: 'local', deviceId });
// One race can be won by luck, so the concurrency case repeats it with a distinct grant per round.
const RACE_ROUNDS = 25;

/**
 * Registers the claim-contract tests for a GrantStore implementation. It asserts with
 * node:assert and takes `describe`/`it` from the caller (default: the runner's globals), so it
 * runs unchanged under Jest and Vitest and imports neither. Each test builds a fresh store.
 */
export function runGrantStoreConformance(
  make: () => Promise<ConformanceHarness>,
  opts: { concurrency: boolean },
  t?: TestApi,
): void {
  const g = globalThis as unknown as Partial<TestApi>;
  const describe = t?.describe ?? g.describe;
  const it = t?.it ?? g.it;
  if (!describe || !it) throw new Error('runGrantStoreConformance needs describe/it globals or an explicit `t`');

  // Every case builds its own harness and takes its ids from it, never from a literal.
  const seeded = async (extra: (ids: ConformanceIds) => Partial<Grant> = () => ({})) => {
    const h = await make();
    const { ids } = h;
    await h.seed({ id: ids.grantId(0), tenantId: ids.tenantId, code: 'K7QM3XPA', expiresAt: IN_10_MIN, ...extra(ids) });
    return h;
  };
  // "A failed claim modifies nothing": snapshot the whole grant before, compare it after.
  const failsUnchanged = async (
    h: ConformanceHarness,
    args: Parameters<GrantStore['claim']>,
    reason: string,
  ) => {
    const id = h.ids.grantId(0);
    const before = await h.read(id);
    assert.deepEqual(await h.store.claim(...args), { ok: false, reason });
    assert.deepStrictEqual(await h.read(id), before);
  };
  const hash = hashCode('K7QM 3XPA');

  describe('GrantStore conformance', () => {
    it('successful claim returns the grant with claimedAt set', async () => {
      const { store, read, ids } = await seeded();
      const r = await store.claim(hash, CLOUD, NOW);
      assert.equal(r.ok, true);
      if (!r.ok) return;
      assert.equal(r.grant.id, ids.grantId(0));
      assert.equal(r.grant.claimedAt?.getTime(), NOW.getTime());
      assert.ok(r.grant.claimedDeviceId);
      const stored = await read(ids.grantId(0));
      assert.equal(stored.claimedAt?.getTime(), NOW.getTime());
      assert.equal(stored.claimedDeviceId, r.grant.claimedDeviceId);
    });

    it('a second claim of the same code fails with used', async () => {
      const h = await seeded();
      assert.equal((await h.store.claim(hash, CLOUD, NOW)).ok, true);
      await failsUnchanged(h, [hash, CLOUD, NOW], 'used');
    });

    it('unknown code fails with not_found', async () => {
      const { store } = await seeded();
      assert.deepEqual(await store.claim(hashCode('AAAAAAAA'), CLOUD, NOW), { ok: false, reason: 'not_found' });
    });

    it('expired claim fails with expired and leaves claimedAt null', async () => {
      const h = await seeded();
      // expiresAt <= now is expired: the boundary instant itself is already too late.
      await failsUnchanged(h, [hash, CLOUD, IN_10_MIN], 'expired');
      const after = await h.read(h.ids.grantId(0));
      assert.equal(after.claimedAt, null);
      assert.equal(after.claimedDeviceId, null);
      assert.equal((await h.store.claim(hash, CLOUD, NOW)).ok, true);
    });

    it('foreign authority fails with wrong_authority and leaves the grant claimable', async () => {
      const h = await seeded((ids) => ({ authority: local(ids.gatewayId) }));
      await failsUnchanged(h, [hash, CLOUD, NOW], 'wrong_authority');
      await failsUnchanged(h, [hash, local(h.ids.otherGatewayId), NOW], 'wrong_authority');
      assert.equal((await h.read(h.ids.grantId(0))).claimedAt, null);
      assert.equal((await h.store.claim(hash, local(h.ids.gatewayId), NOW)).ok, true);
    });

    it('a cloud grant is not claimable by a local authority', async () => {
      const h = await seeded();
      await failsUnchanged(h, [hash, local(h.ids.gatewayId), NOW], 'wrong_authority');
    });

    it('tenant_mismatch leaves the grant claimable', async () => {
      const h = await seeded();
      await failsUnchanged(h, [hash, CLOUD, NOW, { expectedTenantId: h.ids.otherTenantId }], 'tenant_mismatch');
      const after = await h.read(h.ids.grantId(0));
      assert.equal(after.claimedAt, null);
      assert.equal(after.claimedDeviceId, null);
      assert.equal((await h.store.claim(hash, CLOUD, NOW, { expectedTenantId: h.ids.tenantId })).ok, true);
    });

    it('failure precedence: used, then expired, then wrong_authority, then tenant_mismatch', async () => {
      const wrongTenant = (h: ConformanceHarness) => ({ expectedTenantId: h.ids.otherTenantId });

      // Everything wrong at once, but already claimed: used wins.
      let h = await seeded((ids) => ({
        authority: local(ids.gatewayId),
        claimedAt: NOW,
        claimedDeviceId: ids.claimedDeviceId,
      }));
      await failsUnchanged(h, [hash, CLOUD, IN_10_MIN, wrongTenant(h)], 'used');

      // Expired, foreign authority and wrong tenant: expired wins.
      h = await seeded((ids) => ({ authority: local(ids.gatewayId) }));
      await failsUnchanged(h, [hash, CLOUD, IN_10_MIN, wrongTenant(h)], 'expired');

      // Live, foreign authority and wrong tenant: wrong_authority wins.
      h = await seeded((ids) => ({ authority: local(ids.gatewayId) }));
      await failsUnchanged(h, [hash, CLOUD, NOW, wrongTenant(h)], 'wrong_authority');
    });

    const raceName = 'exactly one of two concurrent claims wins';
    const race = async () => {
      const h = await make();
      for (let i = 0; i < RACE_ROUNDS; i++) {
        const code = `RACE${String(i).padStart(4, '0')}`;
        const id = h.ids.grantId(i);
        await h.seed({ id, tenantId: h.ids.tenantId, code, expiresAt: IN_10_MIN });
        const codeHash = hashCode(code);
        const results = await Promise.all([h.store.claim(codeHash, CLOUD, NOW), h.store.claim(codeHash, CLOUD, NOW)]);
        assert.equal(results.filter((r) => r.ok).length, 1, `round ${i}: exactly one winner`);
        assert.deepEqual(results.find((r) => !r.ok), { ok: false, reason: 'used' }, `round ${i}: loser`);
        const winner = results.find((r) => r.ok);
        assert.equal(winner?.ok && winner.grant.claimedDeviceId, (await h.read(id)).claimedDeviceId);
      }
    };
    if (opts.concurrency) {
      it(raceName, race);
    } else if (it.skip) {
      // Reported as skipped, so an opt-out cannot pass for coverage.
      it.skip(raceName, race);
    } else {
      it(`${raceName} (skipped: concurrency opted out)`, () => {});
    }
  });
}
