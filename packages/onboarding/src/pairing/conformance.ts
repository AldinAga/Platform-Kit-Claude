import assert from 'node:assert/strict';
import type { AuthorityRef, Grant, GrantStore } from './grant.js';
import { hashCode } from './hash.js';

/** What an implementation hands the suite: its store plus two test-only doors into its data. */
export interface ConformanceHarness {
  store: GrantStore;
  /** Inserts a grant; the implementation hashes `code` with hashCode, as production does. */
  seed(g: Partial<Grant> & { code: string }): Promise<void>;
  /** Returns the stored grant, so tests can assert that a failed claim changed nothing. */
  read(id: string): Promise<Grant>;
}

interface TestApi {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => Promise<void> | void): void;
}

const NOW = new Date('2026-01-01T12:00:00.000Z');
const IN_10_MIN = new Date(NOW.getTime() + 10 * 60 * 1000);
const CLOUD: AuthorityRef = { kind: 'cloud' };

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

  const seeded = async (extra: Partial<Grant> = {}) => {
    const h = await make();
    await h.seed({ id: 'g1', code: 'K7QM3XPA', expiresAt: IN_10_MIN, ...extra });
    return h;
  };
  const hash = hashCode('K7QM 3XPA');

  describe('GrantStore conformance', () => {
    it('successful claim returns the grant with claimedAt set', async () => {
      const { store, read } = await seeded();
      const r = await store.claim(hash, CLOUD, NOW);
      assert.equal(r.ok, true);
      if (!r.ok) return;
      assert.equal(r.grant.id, 'g1');
      assert.equal(r.grant.claimedAt?.getTime(), NOW.getTime());
      assert.ok(r.grant.claimedDeviceId);
      assert.equal((await read('g1')).claimedAt?.getTime(), NOW.getTime());
    });

    it('a second claim of the same code fails with used', async () => {
      const { store } = await seeded();
      assert.equal((await store.claim(hash, CLOUD, NOW)).ok, true);
      assert.deepEqual(await store.claim(hash, CLOUD, NOW), { ok: false, reason: 'used' });
    });

    it('unknown code fails with not_found', async () => {
      const { store } = await seeded();
      assert.deepEqual(await store.claim(hashCode('AAAAAAAA'), CLOUD, NOW), { ok: false, reason: 'not_found' });
    });

    it('expired claim fails with expired and leaves claimedAt null', async () => {
      const { store, read } = await seeded();
      // expiresAt <= now is expired: the boundary instant itself is already too late.
      assert.deepEqual(await store.claim(hash, CLOUD, IN_10_MIN), { ok: false, reason: 'expired' });
      const after = await read('g1');
      assert.equal(after.claimedAt, null);
      assert.equal(after.claimedDeviceId, null);
      assert.equal((await store.claim(hash, CLOUD, NOW)).ok, true);
    });

    it('foreign authority fails with wrong_authority and leaves the grant claimable', async () => {
      const gateway: AuthorityRef = { kind: 'local', deviceId: 'gw-1' };
      const { store, read } = await seeded({ authority: gateway });
      assert.deepEqual(await store.claim(hash, CLOUD, NOW), { ok: false, reason: 'wrong_authority' });
      assert.deepEqual(await store.claim(hash, { kind: 'local', deviceId: 'gw-2' }, NOW), {
        ok: false,
        reason: 'wrong_authority',
      });
      assert.equal((await read('g1')).claimedAt, null);
      assert.equal((await store.claim(hash, gateway, NOW)).ok, true);
    });

    it('a cloud grant is not claimable by a local authority', async () => {
      const { store } = await seeded();
      assert.deepEqual(await store.claim(hash, { kind: 'local', deviceId: 'gw-1' }, NOW), {
        ok: false,
        reason: 'wrong_authority',
      });
    });

    it('tenant_mismatch leaves the grant claimable', async () => {
      const { store, read } = await seeded({ tenantId: 'tenant-1' });
      assert.deepEqual(await store.claim(hash, CLOUD, NOW, { expectedTenantId: 'tenant-2' }), {
        ok: false,
        reason: 'tenant_mismatch',
      });
      const after = await read('g1');
      assert.equal(after.claimedAt, null);
      assert.equal(after.claimedDeviceId, null);
      assert.equal((await store.claim(hash, CLOUD, NOW, { expectedTenantId: 'tenant-1' })).ok, true);
    });

    it('failure precedence: used, then expired, then wrong_authority, then tenant_mismatch', async () => {
      const gateway: AuthorityRef = { kind: 'local', deviceId: 'gw-1' };
      const wrongTenant = { expectedTenantId: 'tenant-2' };

      // Everything wrong at once, but already claimed: used wins.
      let h = await seeded({ authority: gateway, claimedAt: NOW, claimedDeviceId: 'dev-0' });
      assert.deepEqual(await h.store.claim(hash, CLOUD, IN_10_MIN, wrongTenant), { ok: false, reason: 'used' });

      // Expired, foreign authority and wrong tenant: expired wins.
      h = await seeded({ authority: gateway });
      assert.deepEqual(await h.store.claim(hash, CLOUD, IN_10_MIN, wrongTenant), { ok: false, reason: 'expired' });

      // Live, foreign authority and wrong tenant: wrong_authority wins.
      h = await seeded({ authority: gateway });
      assert.deepEqual(await h.store.claim(hash, CLOUD, NOW, wrongTenant), { ok: false, reason: 'wrong_authority' });
    });

    if (opts.concurrency) {
      it('exactly one of two concurrent claims wins', async () => {
        const { store, read } = await seeded();
        const results = await Promise.all([store.claim(hash, CLOUD, NOW), store.claim(hash, CLOUD, NOW)]);
        assert.equal(results.filter((r) => r.ok).length, 1);
        const loser = results.find((r) => !r.ok);
        assert.deepEqual(loser, { ok: false, reason: 'used' });
        const winner = results.find((r) => r.ok);
        assert.equal(winner?.ok && winner.grant.claimedDeviceId, (await read('g1')).claimedDeviceId);
      });
    }
  });
}
