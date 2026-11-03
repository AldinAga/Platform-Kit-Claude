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

  const seeded = async (extra: Partial<Grant> = {}) => {
    const h = await make();
    await h.seed({ id: 'g1', code: 'K7QM3XPA', expiresAt: IN_10_MIN, ...extra });
    return h;
  };
  // "A failed claim modifies nothing": snapshot the whole grant before, compare it after.
  const failsUnchanged = async (
    h: ConformanceHarness,
    args: Parameters<GrantStore['claim']>,
    reason: string,
  ) => {
    const before = await h.read('g1');
    assert.deepEqual(await h.store.claim(...args), { ok: false, reason });
    assert.deepStrictEqual(await h.read('g1'), before);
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
      const stored = await read('g1');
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
      const after = await h.read('g1');
      assert.equal(after.claimedAt, null);
      assert.equal(after.claimedDeviceId, null);
      assert.equal((await h.store.claim(hash, CLOUD, NOW)).ok, true);
    });

    it('foreign authority fails with wrong_authority and leaves the grant claimable', async () => {
      const gateway: AuthorityRef = { kind: 'local', deviceId: 'gw-1' };
      const h = await seeded({ authority: gateway });
      await failsUnchanged(h, [hash, CLOUD, NOW], 'wrong_authority');
      await failsUnchanged(h, [hash, { kind: 'local', deviceId: 'gw-2' }, NOW], 'wrong_authority');
      assert.equal((await h.read('g1')).claimedAt, null);
      assert.equal((await h.store.claim(hash, gateway, NOW)).ok, true);
    });

    it('a cloud grant is not claimable by a local authority', async () => {
      const h = await seeded();
      await failsUnchanged(h, [hash, { kind: 'local', deviceId: 'gw-1' }, NOW], 'wrong_authority');
    });

    it('tenant_mismatch leaves the grant claimable', async () => {
      const h = await seeded({ tenantId: 'tenant-1' });
      await failsUnchanged(h, [hash, CLOUD, NOW, { expectedTenantId: 'tenant-2' }], 'tenant_mismatch');
      const after = await h.read('g1');
      assert.equal(after.claimedAt, null);
      assert.equal(after.claimedDeviceId, null);
      assert.equal((await h.store.claim(hash, CLOUD, NOW, { expectedTenantId: 'tenant-1' })).ok, true);
    });

    it('failure precedence: used, then expired, then wrong_authority, then tenant_mismatch', async () => {
      const gateway: AuthorityRef = { kind: 'local', deviceId: 'gw-1' };
      const wrongTenant = { expectedTenantId: 'tenant-2' };

      // Everything wrong at once, but already claimed: used wins.
      let h = await seeded({ authority: gateway, claimedAt: NOW, claimedDeviceId: 'dev-0' });
      await failsUnchanged(h, [hash, CLOUD, IN_10_MIN, wrongTenant], 'used');

      // Expired, foreign authority and wrong tenant: expired wins.
      h = await seeded({ authority: gateway });
      await failsUnchanged(h, [hash, CLOUD, IN_10_MIN, wrongTenant], 'expired');

      // Live, foreign authority and wrong tenant: wrong_authority wins.
      h = await seeded({ authority: gateway });
      await failsUnchanged(h, [hash, CLOUD, NOW, wrongTenant], 'wrong_authority');
    });

    const raceName = 'exactly one of two concurrent claims wins';
    const race = async () => {
      const h = await make();
      for (let i = 0; i < RACE_ROUNDS; i++) {
        const code = `RACE${String(i).padStart(4, '0')}`;
        const id = `race-${i}`;
        await h.seed({ id, code, expiresAt: IN_10_MIN });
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
