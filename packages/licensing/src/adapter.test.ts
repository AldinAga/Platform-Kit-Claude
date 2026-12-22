import { describe, expect, it } from 'vitest';
import {
  classifyResponse,
  type LicenceDecision,
  createLicenceChecker,
  createMemoryKeyStore,
  decide,
  decideError,
  LicenceBackoff,
  LicenceRefusal,
  LicenceUnavailable,
  parseRetryAfter,
  saveIfNewer,
  type KeyStore,
  type TransportResponse,
} from './adapter.js';
import { generateSigningKeyPair, signKeySet, signLicenseCheck, type KeySet, type LicenseCheckPayload } from './index.js';
import type { LicenseCheckOutcome } from './hosted-check.js';

const now = new Date('2026-12-21T10:01:00.000Z');
const k1 = generateSigningKeyPair();
const k2 = generateSigningKeyPair();
const s1 = { keyId: 'k1', privateKeyPem: k1.privateKeyPem };
const s2 = { keyId: 'k2', privateKeyPem: k2.privateKeyPem };
const entry = (id: string, pub: string, until: string | null) => ({ key_id: id, public_key: pub, active_from: '2026-01-01T00:00:00Z', active_until: until });
const root: KeySet = { issued_at: '2026-01-01T00:00:00Z', keys: [entry('k1', k1.publicKey, null)] };
const set2 = signKeySet({ type: 'keyset', issued_at: '2026-12-01T00:00:00Z', keys: [entry('k1', k1.publicKey, '2026-12-15T00:00:00Z'), entry('k2', k2.publicKey, null)] }, s1);
const next: KeySet = { issued_at: '2026-12-01T00:00:00Z', keys: set2.payload.keys };

const ok = (body: unknown, extra: Partial<TransportResponse> = {}): TransportResponse => ({ status: 200, text: JSON.stringify(body), ...extra });
const err = (status: number, text = '', retryAfter?: string): TransportResponse => ({ status, text, retryAfter });
const thrown = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return null;
};

describe('classifyResponse', () => {
  it('2xx returns the parsed JSON; a body that is not JSON is unavailable', () => {
    expect(classifyResponse(ok({ a: 1 }))).toEqual({ a: 1 });
    expect(classifyResponse({ status: 201, text: '[]' })).toEqual([]);
    for (const text of ['', 'not json', '<html>']) expect(thrown(() => classifyResponse({ status: 200, text }))).toBeInstanceOf(LicenceUnavailable);
  });

  it('401, 403 and other 4xx are a refusal carrying status and code', () => {
    for (const status of [400, 401, 403, 404, 422]) {
      const e = thrown(() => classifyResponse(err(status, JSON.stringify({ code: 'installation_revoked' })))) as LicenceRefusal;
      expect(e).toBeInstanceOf(LicenceRefusal);
      expect([e.status, e.code]).toEqual([status, 'installation_revoked']);
    }
    expect((thrown(() => classifyResponse(err(401, 'oops'))) as LicenceRefusal).code).toBeNull();
    expect((thrown(() => classifyResponse(err(403, '{"code":5}'))) as LicenceRefusal).code).toBeNull();
  });

  it('429 is a backoff with the Retry-After in milliseconds', () => {
    expect((thrown(() => classifyResponse(err(429, '', '30'))) as LicenceBackoff).retryAfterMs).toBe(30_000);
    expect((thrown(() => classifyResponse(err(429))) as LicenceBackoff).retryAfterMs).toBeNull();
    const e = thrown(() => classifyResponse(err(429, '', 'Mon, 21 Dec 2026 10:02:00 GMT'), now)) as LicenceBackoff;
    expect(e.retryAfterMs).toBe(60_000);
  });

  it('5xx, redirects and 1xx are unavailable, never a verdict', () => {
    for (const status of [500, 502, 503, 301, 304, 100]) expect(thrown(() => classifyResponse(err(status, '{}')))).toBeInstanceOf(LicenceUnavailable);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and dates, caps absurd values, and ignores the rest', () => {
    expect(parseRetryAfter('0')).toBe(0);
    expect(parseRetryAfter(' 5 ')).toBe(5000);
    expect(parseRetryAfter('99999999')).toBe(86_400_000);
    expect(parseRetryAfter('Mon, 21 Dec 2026 09:00:00 GMT', now)).toBe(0);
    for (const bad of [null, undefined, '', 'soon', '-5', '1.5', '10 seconds', 'Retry 21 Dec 2026', '2026-12-21T10:02:00Z', 'Infinity']) {
      expect(parseRetryAfter(bad)).toBeNull();
    }
  });

  it('caps a far-future date at 24 h too: a forged 429 cannot switch checks off, nor overflow a timer', () => {
    expect(parseRetryAfter('Fri, 31 Dec 9999 23:59:59 GMT', now)).toBe(86_400_000);
    expect(parseRetryAfter('Tue, 22 Dec 2026 10:01:00 GMT', now)).toBe(86_400_000);
    expect(parseRetryAfter('18446744073709551616')).toBe(86_400_000);
    expect(parseRetryAfter('Tue, 22 Dec 2026 09:00:00 GMT', now)).toBe(82_740_000);
  });
});

describe('KeyStore', () => {
  it('saves only a strictly newer set', async () => {
    const store = createMemoryKeyStore(next);
    expect(await saveIfNewer(store, root)).toBe(false); // older
    expect(await saveIfNewer(store, next)).toBe(false); // equal
    expect(await store.load()).toBe(next);
    const newer: KeySet = { ...next, issued_at: '2026-12-10T00:00:00Z' };
    expect(await saveIfNewer(store, newer)).toBe(true);
    expect(await store.load()).toBe(newer);
  });

  it('works with an async store', async () => {
    let held = root;
    const store: KeyStore = { load: async () => held, save: async (n) => void (held = n) };
    expect(await saveIfNewer(store, next)).toBe(true);
    expect(held).toBe(next);
  });
});

describe('decide', () => {
  const payload = {} as LicenseCheckPayload;
  const o = (x: Record<string, unknown>) => ({ keySet: root, ...x }) as unknown as LicenseCheckOutcome;
  it('close only for a verified inactive; outage and rejected hold', () => {
    expect(decide(o({ state: 'active', payload }))).toEqual({ action: 'grant', alarm: false });
    expect(decide(o({ state: 'inactive', payload }))).toEqual({ action: 'close', alarm: false });
    expect(decide(o({ state: 'outage', payload }))).toEqual({ action: 'hold', alarm: false });
    expect(decide(o({ state: 'rejected', reason: 'unknown_key', detail: 'fetch_failed' }))).toEqual({ action: 'hold', alarm: false });
    for (const reason of ['unknown_key', 'bad_signature', 'missing_signed', 'wrong_nonce', 'wrong_client', 'expired', 'not_yet_valid', 'bad_format']) {
      const d = decide(o({ state: 'rejected', reason, detail: reason === 'unknown_key' ? 'unknown_key' : undefined }));
      expect(d).toEqual({ action: 'hold', alarm: true });
    }
  });

  it('decideError always holds; only a refusal alarms; foreign errors are rethrown', () => {
    expect(decideError(new LicenceRefusal(401, null, 'x'))).toEqual({ action: 'hold', alarm: true });
    expect(decideError(new LicenceBackoff(5000))).toEqual({ action: 'hold', alarm: false, retryAfterMs: 5000 });
    expect(decideError(new LicenceUnavailable('x'))).toEqual({ action: 'hold', alarm: false });
    expect(() => decideError(new TypeError('bug'))).toThrow(TypeError);
  });
});

describe('createLicenceChecker', () => {
  const none = { subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null, error_code: null };
  const active = { subscription_status: 'active', modules: ['pos'], limits: {}, current_period_end: '2026-12-31T00:00:00.000Z', grace_until: '2027-01-07T00:00:00.000Z', error_code: null };

  /** A fake Central Admin: /v1/licenses/check signed by `signer`, /v1/keys serving `keySets`. */
  function centre(over: Partial<LicenseCheckPayload>, signer = s1, keySets: unknown[] = [], keyStatus = 200) {
    const calls: { method: string; path: string; body?: string }[] = [];
    const transport = async (req: { method: 'GET' | 'POST'; path: string; body?: string }): Promise<TransportResponse> => {
      calls.push(req);
      if (req.path.startsWith('/v1/keys')) return keyStatus === 200 ? ok({ keySets }) : err(keyStatus, '', '10');
      const body = JSON.parse(req.body!) as { clientId: string; nonce: string };
      const payload = { type: 'license_check', product: 'hotel', client_id: body.clientId, installation_id: null, nonce: body.nonce, result: 'active', ...active, issued_at: '2026-12-21T10:00:00.000Z', expires_at: '2026-12-21T10:10:00.000Z', ...over } as LicenseCheckPayload;
      return ok({ status: 'active', signed: signLicenseCheck(payload, signer) });
    };
    return { calls, transport };
  }
  const make = (transport: ReturnType<typeof centre>['transport'], keyStore: KeyStore = createMemoryKeyStore(root)) =>
    ({ keyStore, checker: createLicenceChecker({ transport, keyStore, product: 'hotel', clientId: 'c-1', now: () => now }) });

  it('active grants, suspended closes; the request is a POST to /v1/licenses/check with clientId and nonce', async () => {
    const c = centre({});
    const a = await make(c.transport).checker.check();
    expect(a.decision).toEqual({ action: 'grant', alarm: false });
    expect(c.calls[0]).toMatchObject({ method: 'POST', path: '/v1/licenses/check' });
    expect(JSON.parse(c.calls[0]!.body!)).toMatchObject({ clientId: 'c-1' });
    const s = await make(centre({ result: 'suspended', ...none }).transport).checker.check();
    expect(s.decision).toEqual({ action: 'close', alarm: false });
  });

  it('a transport refusal, backoff or outage propagates for decideError', async () => {
    const t = (status: number) => async () => err(status, '', '7');
    await expect(make(t(401)).checker.check()).rejects.toBeInstanceOf(LicenceRefusal);
    await expect(make(t(429)).checker.check()).rejects.toBeInstanceOf(LicenceBackoff);
    await expect(make(t(503)).checker.check()).rejects.toBeInstanceOf(LicenceUnavailable);
  });

  it('follows a rotation through /v1/keys?since= and saves the new set', async () => {
    const c = centre({}, s2, [set2]);
    const { checker, keyStore } = make(c.transport);
    const r = await checker.check();
    expect(r.decision.action).toBe('grant');
    expect(c.calls[1]).toMatchObject({ method: 'GET', path: '/v1/keys?since=2026-01-01T00%3A00%3A00Z' });
    expect((await keyStore.load()).issued_at).toBe('2026-12-01T00:00:00Z');
  });

  it('a 429 on the key fetch is a hold without alarm, and the store is untouched', async () => {
    const { checker, keyStore } = make(centre({}, s2, [], 429).transport);
    const r = await checker.check();
    expect(r.decision).toEqual({ action: 'hold', alarm: false, retryAfterMs: 10_000 });
    expect(await keyStore.load()).toBe(root);
  });

  it('an answer from a key outside the chain is a hold with alarm', async () => {
    const rogue = generateSigningKeyPair();
    const r = await make(centre({}, { keyId: 'kx', privateKeyPem: rogue.privateKeyPem }, [set2]).transport).checker.check();
    expect(r.decision).toEqual({ action: 'hold', alarm: true });
  });

  it('two checks finishing out of order cannot roll the store back', async () => {
    const newer: KeySet = { issued_at: '2026-12-20T00:00:00Z', keys: next.keys };
    let held = root;
    // Another check stores `newer` while this one is following the rotation to `next`.
    const keyStore: KeyStore = { load: () => held, save: (n) => void (held = n) };
    const c = centre({}, s2, [set2]);
    const racing = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => {
      const res = await c.transport(req);
      if (req.path.startsWith('/v1/keys')) held = newer;
      return res;
    };
    await make(racing, keyStore).checker.check();
    expect(held).toBe(newer);
  });

  it('a forged signature on a real key_id (suspended) is a hold with alarm, never a close', async () => {
    const base = centre({ result: 'suspended', ...none });
    const forged = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => {
      const res = await base.transport(req);
      const body = JSON.parse(res.text) as { signed: { signature: string } };
      const sig = body.signed.signature;
      body.signed.signature = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
      return ok(body);
    };
    const r = await make(forged).checker.check();
    expect(r.outcome).toMatchObject({ state: 'rejected', reason: 'bad_signature' });
    expect(r.decision).toEqual({ action: 'hold', alarm: true });
  });

  it('a raw network error from the transport becomes LicenceUnavailable, so decideError can hold', async () => {
    const down = async () => {
      throw new TypeError('fetch failed');
    };
    const e = await make(down).checker.check().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(LicenceUnavailable);
    expect(decideError(e)).toEqual({ action: 'hold', alarm: false });
  });

  it('key fetch failures keep their class: 401/403 alarm, 429 carries retryAfterMs, 5xx plain hold', async () => {
    const run = async (status: number) => (await make(centre({}, s2, [], status).transport).checker.check()).decision;
    const withKeys = (status: number) => async (req: { method: 'GET' | 'POST'; path: string; body?: string }) =>
      req.path.startsWith('/v1/keys') ? err(status, '{"code":"x"}', '12') : centre({}, s2).transport(req);
    const dec = async (status: number): Promise<LicenceDecision> => (await make(withKeys(status)).checker.check()).decision;
    expect(await dec(401)).toEqual({ action: 'hold', alarm: true });
    expect(await dec(403)).toEqual({ action: 'hold', alarm: true });
    expect(await dec(429)).toEqual({ action: 'hold', alarm: false, retryAfterMs: 12_000 });
    expect(await dec(503)).toEqual({ action: 'hold', alarm: false });
    expect(await run(429)).toEqual({ action: 'hold', alarm: false, retryAfterMs: 10_000 });
  });

  it('a store that fails to save after a followed rotation does not lose the decision', async () => {
    const keyStore: KeyStore = { load: () => root, save: () => { throw new Error('disk full'); } };
    const r = await make(centre({ result: 'suspended', ...none }, s2, [set2]).transport, keyStore).checker.check();
    expect(r.decision).toEqual({ action: 'close', alarm: false });
    expect((r.saveError as Error).message).toBe('disk full');
  });
});

describe('errors across two copies of the package', () => {
  it('decideError goes by the brand, not instanceof', () => {
    const foreign = (kind: string, extra: object = {}) => Object.assign(new Error('x'), { licenceError: kind, ...extra });
    expect(decideError(foreign('refusal'))).toEqual({ action: 'hold', alarm: true });
    expect(decideError(foreign('backoff', { retryAfterMs: 3000 }))).toEqual({ action: 'hold', alarm: false, retryAfterMs: 3000 });
    expect(decideError(foreign('unavailable'))).toEqual({ action: 'hold', alarm: false });
    expect(() => decideError(foreign('other'))).toThrow();
    expect(() => decideError(new TypeError('fetch failed'))).toThrow(TypeError);
  });

  it('decide holds with an alarm on a state it does not know', () => {
    expect(decide({ state: 'something_new', keySet: root } as never)).toEqual({ action: 'hold', alarm: true });
  });
});

describe('saveIfNewer under a race', () => {
  const at = (iso: string): KeySet => ({ issued_at: iso, keys: next.keys });
  const A = at('2026-12-20T00:00:00Z');
  const B = at('2026-12-10T00:00:00Z'); // older than A

  /** Both callers load before either saves: the store answers load late. */
  function slowStore(start: KeySet) {
    let held = start;
    const store: KeyStore = {
      load: async () => {
        const seen = held;
        await new Promise((r) => setTimeout(r, 15));
        return seen;
      },
      save: (n, expected) => {
        if (held.issued_at !== expected) return false;
        held = n;
        return true;
      },
    };
    return { store, get held() { return held; } };
  }

  it('two parallel saves cannot put the older set over the newer one', async () => {
    const s = slowStore(root);
    const [a, b] = await Promise.all([saveIfNewer(s.store, A), saveIfNewer(s.store, B)]);
    expect([a, b]).toEqual([true, false]);
    expect(s.held).toBe(A);
    const s2 = slowStore(root);
    await Promise.all([saveIfNewer(s2.store, B), saveIfNewer(s2.store, A)]);
    expect(s2.held).toBe(A);
  });

  it('a store without compare-and-save is still safe inside one process: calls on it run one after another', async () => {
    let held = root;
    const store: KeyStore = {
      load: async () => {
        const seen = held;
        await new Promise((r) => setTimeout(r, 15));
        return seen;
      },
      save: (n) => void (held = n), // no expected-value check
    };
    const [a, b] = await Promise.all([saveIfNewer(store, A), saveIfNewer(store, B)]);
    expect([a, b]).toEqual([true, false]);
    expect(held).toBe(A);
  });

  it('a second process that wins between load and save makes the compare-and-save fail, then it reloads', async () => {
    let held = root;
    let sneaked = false;
    const store: KeyStore = {
      load: () => held,
      save: (n, expected) => {
        if (!sneaked) {
          sneaked = true;
          held = A; // another process wrote A after our load
        }
        if (held.issued_at !== expected) return false;
        held = n;
        return true;
      },
    };
    expect(await saveIfNewer(store, B)).toBe(false);
    expect(held).toBe(A);
  });

  it('a failing save does not block later saves on the same store', async () => {
    let fail = true;
    let held = root;
    const store: KeyStore = { load: () => held, save: (n) => { if (fail) throw new Error('x'); held = n; } };
    await expect(saveIfNewer(store, A)).rejects.toThrow('x');
    fail = false;
    expect(await saveIfNewer(store, A)).toBe(true);
  });
});
