import { describe, expect, it } from 'vitest';
import {
  checkLicense,
  generateSigningKeyPair,
  MAX_KEY_PAGES,
  MAX_SETS_PER_PAGE,
  parseKeySetsResponse,
  signKeySet,
  signLicenseCheck,
  walkKeyChain,
  type KeySet,
  type LicenseCheckPayload,
  type SignedKeySet,
} from './index.js';

const now = new Date('2026-12-21T10:01:00.000Z');
const ISSUED = '2026-12-21T10:00:00.000Z';
const EXPIRES = '2026-12-21T10:10:00.000Z';

const k1 = generateSigningKeyPair();
const k2 = generateSigningKeyPair();
const k3 = generateSigningKeyPair();
const s1 = { keyId: 'k1', privateKeyPem: k1.privateKeyPem };
const s2 = { keyId: 'k2', privateKeyPem: k2.privateKeyPem };
const root: KeySet = {
  issued_at: '2026-01-01T00:00:00Z',
  keys: [{ key_id: 'k1', public_key: k1.publicKey, active_from: '2026-01-01T00:00:00Z', active_until: null }],
};
const entry = (id: string, pub: string, from: string, until: string | null) => ({ key_id: id, public_key: pub, active_from: from, active_until: until });
// root -> set2 (k1 retired, k2 open) -> set3 (k2 open, k3 open)
const set2 = signKeySet({ type: 'keyset', issued_at: '2026-12-01T00:00:00Z', keys: [entry('k1', k1.publicKey, '2026-01-01T00:00:00Z', '2026-12-15T00:00:00Z'), entry('k2', k2.publicKey, '2026-12-01T00:00:00Z', null)] }, s1);
const set3 = signKeySet({ type: 'keyset', issued_at: '2026-12-10T00:00:00Z', keys: [entry('k2', k2.publicKey, '2026-12-01T00:00:00Z', null), entry('k3', k3.publicKey, '2026-12-10T00:00:00Z', null)] }, s2);

const none = { subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null, error_code: null };
const active = { subscription_status: 'active', modules: ['kds', 'pos'], limits: { sms: 100 }, current_period_end: '2026-12-31T00:00:00.000Z', grace_until: '2027-01-07T00:00:00.000Z', error_code: null };

type Body = { clientId: string; installationId?: string; nonce: string };

/** What POST /v1/licenses/check answers (docs/contracts/signed-license-check.md): legacy fields plus `signed`. */
function centre(over: Partial<LicenseCheckPayload>, signer = s1, legacy: Record<string, unknown> = {}) {
  return (body: Body) => {
    const payload = {
      type: 'license_check', product: 'hotel', client_id: body.clientId, installation_id: body.installationId ?? null,
      nonce: body.nonce, result: 'active', ...active, issued_at: ISSUED, expires_at: EXPIRES, ...over,
    } as LicenseCheckPayload;
    const json = { status: payload.result, modules: payload.modules, ...legacy, signed: signLicenseCheck(payload, signer) };
    return Promise.resolve(JSON.parse(JSON.stringify(json)) as unknown);
  };
}
const base = { keySet: root, product: 'hotel', clientId: 'c-1', now: () => now };

describe('checkLicense', () => {
  it('active answer: modules and limits from the signed payload', async () => {
    const out = await checkLicense({ ...base, request: centre({}) });
    expect(out.state).toBe('active');
    if (out.state === 'active') expect(out.payload.modules).toEqual(['kds', 'pos']);
  });

  it('expired, suspended and none are inactive; error is an outage', async () => {
    const mk = (result: LicenseCheckPayload['result'], extra: Partial<LicenseCheckPayload> = {}) =>
      checkLicense({ ...base, request: centre({ result, ...none, ...extra }) });
    expect((await mk('suspended')).state).toBe('inactive');
    expect((await mk('none')).state).toBe('inactive');
    expect((await mk('expired', { current_period_end: '2026-12-01T00:00:00.000Z', grace_until: '2026-12-08T00:00:00.000Z' })).state).toBe('inactive');
    expect((await mk('error', { error_code: 'invalid_limit' })).state).toBe('outage');
  });

  it('ignores the unsigned top-level fields: legacy says active, signed says none', async () => {
    const out = await checkLicense({ ...base, request: centre({ result: 'none', ...none }, s1, { status: 'active', modules: ['pos'] }) });
    expect(out.state).toBe('inactive');
  });

  it('sends a fresh nonce each time, and installationId only when given', async () => {
    const seen: Body[] = [];
    const req = (b: Body) => (seen.push(b), centre({})(b));
    await checkLicense({ ...base, request: req });
    await checkLicense({ ...base, request: req, installationId: 'i-1' });
    expect(seen[0]!.nonce).not.toBe(seen[1]!.nonce);
    expect(seen[0]!.nonce).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect('installationId' in seen[0]!).toBe(false);
    expect(seen[1]!.installationId).toBe('i-1');
  });

  it('rejects a replayed answer (another request\'s nonce), a missing signed and a wrong client', async () => {
    const replay = await checkLicense({ ...base, request: () => centre({})({ clientId: 'c-1', nonce: 'AAAAAAAAAAAAAAAAAAAAAA' }) });
    expect(replay).toMatchObject({ state: 'rejected', reason: 'wrong_nonce' });
    expect(await checkLicense({ ...base, request: () => Promise.resolve({ status: 'active', modules: ['pos'] }) })).toMatchObject({ state: 'rejected', reason: 'missing_signed' });
    expect(await checkLicense({ ...base, request: () => Promise.resolve(null) })).toMatchObject({ state: 'rejected', reason: 'missing_signed' });
    expect(await checkLicense({ ...base, request: centre({ client_id: 'other' }) })).toMatchObject({ state: 'rejected', reason: 'wrong_client' });
  });

  const keysServer = (sets: unknown[]) => {
    const asked: string[] = [];
    return { asked, fetchKeys: async (since: string) => (asked.push(since), { keySets: sets }) };
  };

  it('rotation: unknown_key walks the chain once and verifies the same answer again, no second request', async () => {
    let requests = 0;
    const k = keysServer([set2, set3]);
    const out = await checkLicense({ ...base, request: (b) => (requests++, centre({}, s2)(b)), fetchKeys: k.fetchKeys });
    expect(out.state).toBe('active');
    expect(out.keySet.issued_at).toBe('2026-12-10T00:00:00Z');
    expect(requests).toBe(1);
    expect(k.asked[0]).toBe(root.issued_at);
  });

  it('rotation without fetchKeys, or keys that bring nothing, throw or are not enough: rejected unknown_key, keySet unchanged', async () => {
    expect(await checkLicense({ ...base, request: centre({}, s2) })).toMatchObject({ state: 'rejected', reason: 'unknown_key' });
    const k = keysServer([]);
    const out = await checkLicense({ ...base, request: centre({}, s2), fetchKeys: k.fetchKeys });
    expect(out).toMatchObject({ state: 'rejected', reason: 'unknown_key' });
    expect(out.keySet).toBe(root);
    const failing = await checkLicense({ ...base, request: centre({}, s2), fetchKeys: async () => { throw new Error('down'); } });
    expect(failing).toMatchObject({ state: 'rejected', reason: 'unknown_key' });
    expect(failing.keySet).toBe(root);
  });

  it('the key source cannot replace the root: a rollback, a set from outside the chain, or a set without the signer is not accepted', async () => {
    const rogue = generateSigningKeyPair();
    const rogueSet = signKeySet({ type: 'keyset', issued_at: '2026-12-12T00:00:00Z', keys: [entry('k2', rogue.publicKey, '2026-12-01T00:00:00Z', null)] }, { keyId: 'k2', privateKeyPem: rogue.privateKeyPem });
    const older = signKeySet({ type: 'keyset', issued_at: '2025-06-01T00:00:00Z', keys: [entry('k2', k2.publicKey, '2025-06-01T00:00:00Z', null)] }, s1);
    for (const sets of [[rogueSet], [older], [set3]]) {
      const out = await checkLicense({ ...base, request: centre({}, s2), fetchKeys: keysServer(sets).fetchKeys });
      expect(out).toMatchObject({ state: 'rejected', reason: 'unknown_key' });
      expect(out.keySet).toBe(root);
    }
  });

  it('a stale (authentic, older) set changes nothing: keySet stays set3 and the alarm detail is unknown_key', async () => {
    const trusted3 = (await walkKeyChain({ start: root, fetchSince: async () => ({ keySets: [set2, set3] }) })).trusted;
    const k4 = generateSigningKeyPair();
    const out = await checkLicense({ ...base, keySet: trusted3, request: centre({}, { keyId: 'k4', privateKeyPem: k4.privateKeyPem }), fetchKeys: keysServer([set2]).fetchKeys });
    expect(out).toMatchObject({ state: 'rejected', reason: 'unknown_key', detail: 'unknown_key' });
    expect(out.keySet).toBe(trusted3);
  });

  it('detail tells an outage from an alarm', async () => {
    const down = await checkLicense({ ...base, request: centre({}, s2), fetchKeys: async () => { throw new Error('down'); } });
    expect(down).toMatchObject({ reason: 'unknown_key', detail: 'fetch_failed' });
    const odd = await checkLicense({ ...base, request: centre({}, s2), fetchKeys: async () => 'nope' });
    expect(odd).toMatchObject({ reason: 'unknown_key', detail: 'fetch_failed' });
    expect(await checkLicense({ ...base, request: centre({}, s2), fetchKeys: keysServer([]).fetchKeys })).toMatchObject({ detail: 'unknown_key' });
    expect(await checkLicense({ ...base, request: centre({}, s2) })).toMatchObject({ detail: 'unknown_key' });
    expect('detail' in (await checkLicense({ ...base, request: centre({ client_id: 'x' }) }))).toBe(false);
  });

  it('fetchKeys is called only for unknown_key', async () => {
    let calls = 0;
    const fetchKeys = async () => (calls++, { keySets: [set2] });
    await checkLicense({ ...base, request: centre({}), fetchKeys });
    await checkLicense({ ...base, request: centre({ client_id: 'other' }), fetchKeys });
    await checkLicense({ ...base, request: () => Promise.resolve({}), fetchKeys });
    expect(calls).toBe(0);
  });

  it('product and installation bindings reach the outcome', async () => {
    expect(await checkLicense({ ...base, request: centre({ product: 'pos' }) })).toMatchObject({ reason: 'wrong_product' });
    expect(await checkLicense({ ...base, installationId: 'i-1', request: centre({ installation_id: 'i-2' }) })).toMatchObject({ reason: 'wrong_installation' });
    expect((await checkLicense({ ...base, installationId: 'i-1', request: centre({}) })).state).toBe('active');
    // '' is absent: not sent, and the answer must carry null.
    const seen: Body[] = [];
    const out = await checkLicense({ ...base, installationId: '', request: (b) => (seen.push(b), centre({})(b)) });
    expect(out.state).toBe('active');
    expect('installationId' in seen[0]!).toBe(false);
  });

  it('skewMs is passed on', async () => {
    const late = () => new Date('2026-12-21T10:12:00.000Z'); // 2 minutes past expires_at
    expect((await checkLicense({ ...base, request: centre({}), now: late })).state).toBe('active');
    expect(await checkLicense({ ...base, request: centre({}), now: late, skewMs: 0 })).toMatchObject({ reason: 'expired' });
  });

  it('a bad configuration throws TypeError before any request, so it is never read as an outage', async () => {
    let requests = 0;
    const request = (b: Body) => (requests++, centre({})(b));
    for (const bad of [{ skewMs: 300001 }, { skewMs: -1 }, { skewMs: 1.5 }, { now: () => new Date(NaN) }, { now: () => 'x' as never }, { product: '' }, { clientId: '' }]) {
      await expect(checkLicense({ ...base, request, ...bad })).rejects.toThrow(/^checkLicense: /);
    }
    expect(requests).toBe(0);
  });

  it('a transport error propagates: an unreachable centre is not an answer', async () => {
    await expect(checkLicense({ ...base, request: () => Promise.reject(new Error('down')) })).rejects.toThrow('down');
  });

  it('rejects an answer past its lifetime and one from the future', async () => {
    expect(await checkLicense({ ...base, request: centre({}), now: () => new Date('2026-12-21T10:16:00.000Z') })).toMatchObject({ reason: 'expired' });
    expect(await checkLicense({ ...base, request: centre({}), now: () => new Date('2026-12-21T09:50:00.000Z') })).toMatchObject({ reason: 'not_yet_valid' });
  });
});

describe('parseKeySetsResponse', () => {
  it('reads the since form and the bare latest set, nothing else', () => {
    expect(parseKeySetsResponse({ keySets: [set2] })).toEqual([set2]);
    expect(parseKeySetsResponse(set2)).toEqual([set2]);
    for (const bad of [null, undefined, 1, 'x', [], {}, { keySets: 'x' }, { key_id: 1, payload: {} }]) expect(parseKeySetsResponse(bad)).toBeNull();
  });
});

describe('walkKeyChain', () => {
  const server = (pages: unknown[][]) => {
    const asked: string[] = [];
    let i = 0;
    return { asked, fetchSince: async (since: string) => (asked.push(since), { keySets: pages[Math.min(i++, pages.length - 1)] }) };
  };

  it('accepts the chain in order and asks with the trusted issued_at', async () => {
    const s = server([[set2, set3], []]);
    const r = await walkKeyChain({ start: root, fetchSince: s.fetchSince });
    expect(r.trusted.issued_at).toBe('2026-12-10T00:00:00Z');
    expect(r.accepted).toEqual([set2, set3]);
    expect(r.stopped).toBe('complete');
    expect(s.asked).toEqual(['2026-01-01T00:00:00Z', '2026-12-10T00:00:00Z']);
  });

  it('stops with complete after a page that brings nothing new, no_progress when it never did', async () => {
    const r = await walkKeyChain({ start: root, fetchSince: server([[set2], []]).fetchSince });
    expect(r.accepted).toEqual([set2]);
    expect(r.stopped).toBe('complete');
    expect((await walkKeyChain({ start: root, fetchSince: server([[]]).fetchSince })).stopped).toBe('no_progress');
  });

  it('skips an authentic set that is not newer than the trusted one', async () => {
    const trusted3 = (await walkKeyChain({ start: root, fetchSince: server([[set2, set3], []]).fetchSince })).trusted;
    const r = await walkKeyChain({ start: trusted3, fetchSince: server([[set3]]).fetchSince });
    expect(r.stopped).toBe('no_progress');
    expect(r.trusted).toBe(trusted3);
  });

  it('stops at the first refused set and keeps what chained; out-of-order is a refusal', async () => {
    const r = await walkKeyChain({ start: root, fetchSince: server([[set3, set2]]).fetchSince });
    expect(r.stopped).toBe('refused');
    expect(r.accepted).toEqual([]);
    expect(r.trusted).toBe(root);
    const forged = { ...set2, signature: (set2.signature[0] === 'A' ? 'B' : 'A') + set2.signature.slice(1) };
    const r2 = await walkKeyChain({ start: root, fetchSince: server([[forged]]).fetchSince });
    expect(r2).toMatchObject({ stopped: 'refused', detail: 'bad_signature' });
  });

  it('a failing fetch or an odd body ends the walk with what was accepted', async () => {
    let n = 0;
    const r = await walkKeyChain({ start: root, fetchSince: async () => { if (n++ === 0) return { keySets: [set2] }; throw new Error('timeout'); } });
    expect(r).toMatchObject({ stopped: 'fetch_failed', detail: 'timeout' });
    expect(r.accepted).toEqual([set2]);
    expect(r.trusted.issued_at).toBe('2026-12-01T00:00:00Z');
    expect((await walkKeyChain({ start: root, fetchSince: async () => 'nope' })).stopped).toBe('bad_response');
  });

  it('never loops: progress on every page stops at the page limit', async () => {
    const s = server([[set2], [set3]]);
    const r = await walkKeyChain({ start: root, maxPages: 2, fetchSince: s.fetchSince });
    expect(r.stopped).toBe('page_limit');
    expect(s.asked).toHaveLength(2);
    expect(MAX_KEY_PAGES).toBe(10);
  });

  it('keeps what chained when a later set in the same page is forged', async () => {
    const forged3 = { ...set3, signature: (set3.signature[0] === 'A' ? 'B' : 'A') + set3.signature.slice(1) };
    const r = await walkKeyChain({ start: root, fetchSince: server([[set2, forged3]]).fetchSince });
    expect(r).toMatchObject({ stopped: 'refused', detail: 'bad_signature' });
    expect(r.accepted).toEqual([set2]);
    expect(r.trusted.issued_at).toBe('2026-12-01T00:00:00Z');
  });

  it('exactly MAX_SETS_PER_PAGE sets are read, one more is a bad response', async () => {
    const page = (n: number) => [set2, ...Array.from({ length: n - 1 }, () => set3)];
    const r = await walkKeyChain({ start: root, fetchSince: server([page(MAX_SETS_PER_PAGE)]).fetchSince });
    expect(r.stopped).not.toBe('bad_response');
    expect(r.accepted).toEqual([set2, set3]);
  });

  it('page size and page count are bounded', async () => {
    expect((await walkKeyChain({ start: root, fetchSince: server([Array.from({ length: MAX_SETS_PER_PAGE + 1 }, () => set2)]).fetchSince })).stopped).toBe('bad_response');
    // A chain of 12 sets, each signed by the previous key: the default stops at 10 pages.
    const pairs = Array.from({ length: 12 }, () => generateSigningKeyPair());
    const chainStart: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [entry('c0', pairs[0]!.publicKey, '2026-01-01T00:00:00Z', null)] };
    const chain = pairs.slice(1).map((pair, i) =>
      signKeySet({ type: 'keyset', issued_at: `2026-02-${String(i + 1).padStart(2, '0')}T00:00:00Z`, keys: [entry(`c${i + 1}`, pair.publicKey, '2026-01-01T00:00:00Z', null)] }, { keyId: `c${i}`, privateKeyPem: pairs[i]!.privateKeyPem }),
    );
    const onePerPage = () => {
      let i = 0;
      return async () => ({ keySets: [chain[i++]] });
    };
    const def = await walkKeyChain({ start: chainStart, fetchSince: onePerPage() });
    expect(def.stopped).toBe('page_limit');
    expect(def.accepted).toHaveLength(MAX_KEY_PAGES);
    const inf = await walkKeyChain({ start: chainStart, maxPages: Infinity, fetchSince: onePerPage() });
    expect(inf.accepted).toHaveLength(MAX_KEY_PAGES);
    const zero = await walkKeyChain({ start: chainStart, maxPages: 0, fetchSince: onePerPage() });
    expect(zero.accepted).toHaveLength(1);
    await expect(walkKeyChain({ start: chainStart, maxPages: NaN, fetchSince: onePerPage() })).rejects.toThrow(TypeError);
  });

  it('a corrupt trusted start is a refusal, not a throw', async () => {
    const r = await walkKeyChain({ start: { issued_at: 'garbage', keys: [] }, fetchSince: server([[set2]]).fetchSince });
    expect(r.stopped).toBe('refused');
  });
});
