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
  saveKeySet,
  safeCause,
  type SafeCause,
  type KeyStore,
  type TransportResponse,
} from './adapter.js';
import { EMPTY_MEMORY, generateSigningKeyPair, signKeySet, signLicenseCheck, type KeySet, type LicenseCheckPayload } from './index.js';
import type { LicenseCheckOutcome } from './hosted-check.js';
import type { VerifierMemory } from './evaluate.js';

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
    expect(parseRetryAfter('0')).toBeNull(); // no usable wait: the product's default applies
    expect(parseRetryAfter(' 5 ')).toBe(5000);
    expect(parseRetryAfter('99999999')).toBe(86_400_000);
    expect(parseRetryAfter('Mon, 21 Dec 2026 09:00:00 GMT', now)).toBeNull(); // a date in the past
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
    const store: KeyStore = { load: async () => held, save: async (n) => ((held = n), true) };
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

  describe('memoryStore.update: the watermark is lowered only from an answer that was just verified', () => {
    const high: VerifierMemory = { ...EMPTY_MEMORY, highestNow: '2026-12-25T00:00:00.000Z', highestRevision: 6 };
    const holder = (m: VerifierMemory) => {
      const h = { m, updates: 0 };
      return Object.assign(h, { update: (fn: (x: VerifierMemory) => VerifierMemory) => { h.updates++; h.m = fn(h.m); } });
    };
    const settle = () => new Promise((r) => setTimeout(r, 10));
    const make2 = (transport: ReturnType<typeof centre>['transport'], ms: { update: (fn: (x: VerifierMemory) => VerifierMemory) => void | Promise<void> }, extra: object = {}) =>
      createLicenceChecker({ transport, keyStore: createMemoryKeyStore(root), memoryStore: ms, product: 'hotel', clientId: 'c-1', now: () => now, ...extra });

    it('active and inactive answers lower highestNow to their signed issued_at and keep the rest of the memory', async () => {
      for (const over of [{}, { result: 'suspended' as const, ...none }]) {
        const ms = holder(high);
        await make2(centre(over).transport, ms).check();
        await settle();
        expect(ms.m).toEqual({ ...high, highestNow: '2026-12-21T10:00:00.000Z' });
        expect(ms.updates).toBe(1);
      }
    });
    it('an outage answer (result error, signed) also counts as verified', async () => {
      const ms = holder(high);
      await make2(centre({ result: 'error', ...none, error_code: 'x' }).transport, ms).check();
      await settle();
      expect(ms.updates).toBe(1);
    });
    it('a rejected answer (wrong signer, wrong product, expired) never calls update', async () => {
      for (const t of [centre({}, s2).transport, centre({ product: 'pos' }).transport, centre({ issued_at: '2026-12-21T09:00:00.000Z', expires_at: '2026-12-21T09:10:00.000Z' }).transport]) {
        const ms = holder(high);
        const r = await make2(t, ms).check();
        await settle();
        expect(r.outcome.state).toBe('rejected');
        expect(ms.updates).toBe(0);
        expect(ms.m).toBe(high);
      }
    });
    it('a transport error never calls update', async () => {
      const ms = holder(high);
      await expect(make2(async () => err(503), ms).check()).rejects.toBeInstanceOf(LicenceUnavailable);
      await settle();
      expect(ms.updates).toBe(0);
    });
    it('the update function leaves a lower watermark and a memory without one untouched (same object)', async () => {
      let fn!: (x: VerifierMemory) => VerifierMemory;
      await make2(centre({}).transport, { update: (f) => { fn = f; } }).check();
      await settle();
      const low = { ...EMPTY_MEMORY, highestNow: '2026-12-21T09:00:00.000Z' };
      expect(fn(low)).toBe(low);
      expect(fn(EMPTY_MEMORY)).toBe(EMPTY_MEMORY);
    });
    it('a throwing or a hanging store is reported to onMemoryError and never delays or changes the decision', async () => {
      const seen: unknown[] = [];
      const bad = await make2(centre({ result: 'suspended', ...none }).transport, { update: () => { throw new Error('disk'); } }, { onMemoryError: (e: unknown) => seen.push(e) }).check();
      expect(bad.decision.action).toBe('close');
      const hung = await make2(centre({}).transport, { update: () => new Promise<void>(() => undefined) }, { storeTimeoutMs: 20, onMemoryError: (e: unknown) => seen.push(e) }).check();
      expect(hung.decision.action).toBe('grant');
      await new Promise((r) => setTimeout(r, 60));
      expect(seen.map((e) => (e as { message: string }).message)).toEqual(['disk', expect.stringMatching(/timed out/)]);
    });
    it('updates of one store never overlap and run in order; flushMemory waits for them', async () => {
      let active = 0;
      let maxActive = 0;
      let n = 0;
      const order: number[] = [];
      let open!: () => void;
      const gate = new Promise<void>((r) => { open = r; });
      const ms = { update: async (fn: (x: VerifierMemory) => VerifierMemory) => { const id = ++n; active++; maxActive = Math.max(maxActive, active); await gate; fn(EMPTY_MEMORY); order.push(id); active--; } };
      const checker = make2(centre({}).transport, ms);
      await Promise.all([checker.check(), checker.check(), checker.check()]);
      await settle();
      expect(n).toBe(1); // the gate is closed: only the first update has started, the others wait their turn
      expect(order).toEqual([]);
      open();
      await checker.flushMemory();
      expect(order).toEqual([1, 2, 3]);
      expect(maxActive).toBe(1);
    });
    it('each update gets its own full timeout from when it starts: a long queue is not a timeout', async () => {
      const seen: unknown[] = [];
      const done: number[] = [];
      let n = 0;
      const ms = { update: async () => { const id = ++n; await new Promise((r) => setTimeout(r, 30)); done.push(id); } };
      const checker = make2(centre({}).transport, ms, { storeTimeoutMs: 50, onMemoryError: (e: unknown) => seen.push(e) });
      await Promise.all([checker.check(), checker.check(), checker.check()]); // 3 x 30 ms: the third ends at 90 ms, past 50 ms from queueing
      await checker.flushMemory();
      expect(done).toEqual([1, 2, 3]);
      expect(seen).toEqual([]);
    });
    it('the queue count goes down when an update finishes: 9 successive checks on one store are all applied', async () => {
      const seen: unknown[] = [];
      let calls = 0;
      const ms = { update: () => { calls++; } };
      const checker = make2(centre({}).transport, ms, { onMemoryError: (e: unknown) => seen.push(e) });
      for (let i = 0; i < 9; i++) {
        await checker.check();
        await checker.flushMemory();
      }
      expect(seen).toEqual([]);
      expect(calls).toBe(9);
    });
    it('with no timeout a stuck update blocks the queue: at most 8 wait, the rest are dropped with an error', async () => {
      const seen: { message: string }[] = [];
      const ms = { update: () => new Promise<void>(() => undefined) };
      const checker = make2(centre({}).transport, ms, { storeTimeoutMs: null, onMemoryError: (e: unknown) => seen.push(e as { message: string }) });
      for (let i = 0; i < 11; i++) await checker.check();
      await settle();
      expect(seen).toHaveLength(3);
      expect(seen[0]!.message).toMatch(/queue is full/);
    });
    it('a stuck update releases the next one after the timeout, and flushMemory still resolves', async () => {
      let calls = 0;
      const ms = { update: () => (++calls === 1 ? new Promise<void>(() => undefined) : undefined) };
      const checker = make2(centre({}).transport, ms, { storeTimeoutMs: 20, onMemoryError: () => undefined });
      await checker.check();
      await checker.check();
      await checker.flushMemory();
      expect(calls).toBe(2);
    });
    it('check() returns before a stuck update, even without any store timeout (a close is never delayed)', async () => {
      const r = await make2(centre({ result: 'suspended', ...none }).transport, { update: () => new Promise<void>(() => undefined) }, { storeTimeoutMs: null }).check();
      expect(r.decision.action).toBe('close');
    });
    it('a throwing onMemoryError does not become an unhandled rejection', async () => {
      await make2(centre({}).transport, { update: () => { throw new Error('x'); } }, { onMemoryError: () => { throw new Error('cb'); } }).check();
      await settle();
    });
  });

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
    const keyStore: KeyStore = { load: () => held, save: (n) => ((held = n), true) };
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
    expect(decideError(e)).toMatchObject({ action: 'hold', alarm: false, cause: { name: 'TypeError', message: 'fetch failed' } });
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
      save: (n) => ((held = n), true), // no expected-value check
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
    const store: KeyStore = { load: () => held, save: (n) => { if (fail) throw new Error('x'); held = n; return true; } };
    await expect(saveIfNewer(store, A)).rejects.toThrow('x');
    fail = false;
    expect(await saveIfNewer(store, A)).toBe(true);
  });
});

describe('compare-and-save, exhaustively', () => {
  const at = (iso: string): KeySet => ({ issued_at: iso, keys: next.keys });
  const A = at('2026-12-20T00:00:00Z');
  const B = at('2026-12-10T00:00:00Z');
  const C = at('2026-12-15T00:00:00Z');

  it('a winner that wrote an OLDER set than ours: the retry reloads and saves ours', async () => {
    let held = root;
    let loads = 0;
    let sneaked = false;
    const store: KeyStore = {
      load: () => (loads++, held),
      save: (n, expected) => {
        if (!sneaked) {
          sneaked = true;
          held = B; // another process wrote B (older than A) after our load
        }
        if (held.issued_at !== expected) return false;
        held = n;
        return true;
      },
    };
    expect(await saveKeySet(store, A)).toBe('saved');
    expect(held).toBe(A);
    expect(loads).toBe(2); // the second attempt reloaded
  });

  it('the retry compares against the reloaded value, not the first one', async () => {
    let held = root;
    let sneaked = false;
    const store: KeyStore = {
      load: () => held,
      save: (n, expected) => {
        if (!sneaked) {
          sneaked = true;
          held = C;
        }
        if (held.issued_at !== expected) return false;
        held = n;
        return true;
      },
    };
    expect(await saveKeySet(store, A)).toBe('saved');
    expect(held).toBe(A);
  });

  it('three attempts, no more: a save that always loses stops after 3 and does not report success', async () => {
    let saves = 0;
    const store: KeyStore = { load: () => root, save: () => (saves++, false) };
    expect(await saveKeySet(store, A)).toBe('lost_race');
    expect(saves).toBe(3);
    expect(await saveIfNewer(store, A)).toBe(false);
  });

  it('boundary: losing twice then winning saves; the third loss is the last', async () => {
    let tries = 0;
    const flaky = (winOn: number): KeyStore => {
      tries = 0;
      return { load: () => root, save: () => ++tries === winOn };
    };
    expect(await saveKeySet(flaky(3), A)).toBe('saved');
    expect(await saveKeySet(flaky(4), A)).toBe('lost_race');
  });

  it('the in-memory store refuses a stale expected value', async () => {
    const store = createMemoryKeyStore(root);
    expect(store.save(B, 'not-the-held-value')).toBe(false);
    expect(await store.load()).toBe(root);
    expect(store.save(B, root.issued_at)).toBe(true);
    expect(await store.load()).toBe(B);
    expect(store.save(A, root.issued_at)).toBe(false); // root's value is stale now
    expect(await store.load()).toBe(B);
  });

  it('the in-memory store keeps expires_at of a saved set across load', async () => {
    const store = createMemoryKeyStore(root);
    const withEnd: KeySet = { ...B, expires_at: '2027-06-01T00:00:00Z' };
    expect(store.save(withEnd, root.issued_at)).toBe(true);
    expect((await store.load()).expires_at).toBe('2027-06-01T00:00:00Z');
  });

  it('check() reports save_lost_race instead of staying silent', async () => {
    const keyStore: KeyStore = { load: () => root, save: () => false };
    const c = centre2();
    const r = await createLicenceChecker({ transport: c, keyStore, product: 'hotel', clientId: 'c-1', now: () => now }).check();
    expect(r.decision.action).toBe('grant');
    expect((r.saveError as { code: string }).code).toBe('save_lost_race');
  });

  it('a store that never answers cannot block the next save: timeoutMs', async () => {
    const hung: KeyStore = { load: () => new Promise<KeySet>(() => undefined), save: () => true };
    await expect(saveKeySet(hung, A, { timeoutMs: 20 })).rejects.toThrow(/timed out/);
    // the chain went on: another call on the same object is answered (and times out the same way, not forever)
    await expect(saveKeySet(hung, A, { timeoutMs: 20 })).rejects.toThrow(/timed out/);
  });

  it('the checker times out a hanging store load', async () => {
    const hung: KeyStore = { load: () => new Promise<KeySet>(() => undefined), save: () => true };
    const checker = createLicenceChecker({ transport: centre2(), keyStore: hung, product: 'hotel', clientId: 'c-1', now: () => now, storeTimeoutMs: 20 });
    const e = await checker.check().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(LicenceUnavailable);
    expect(((e as LicenceUnavailable).cause as { message: string }).message).toMatch(/timed out/);
    // the decision, not just a refusal: a hold with the cause
    expect(checker.decideError(e)).toMatchObject({ action: 'hold', alarm: false });
    const thrown = createLicenceChecker({ transport: centre2(), keyStore: { load: () => { throw new Error('disk'); }, save: () => true }, product: 'hotel', clientId: 'c-1', now: () => now });
    expect(thrown.decideError(await thrown.check().catch((x: unknown) => x))).toMatchObject({ action: 'hold', cause: { name: 'Error', message: 'disk' } });
  });

  it('a store without CAS: a save that outlives its timeout cannot land after a newer one', async () => {
    let held = root;
    let calls = 0;
    const log: string[] = [];
    const store: KeyStore = {
      load: () => held,
      save: async (n) => {
        const mine = ++calls;
        if (mine === 1) await new Promise((r) => setTimeout(r, 60)); // first save hangs past the timeout
        held = n;
        log.push(n === A ? 'A' : 'B');
        return true;
      },
    };
    const first = saveKeySet(store, B, { timeoutMs: 20 }).catch((e: Error) => e.message);
    const second = saveKeySet(store, A, { timeoutMs: 20 }).catch((e: Error) => e.message);
    expect(await first).toMatch(/timed out/);
    await second;
    // the late B landed first, then the newer A: never A then B
    expect(log).toEqual(['B', 'A']);
    expect(held).toBe(A);
  });

  it('the checker passes storeTimeoutMs to the save: a hanging save is a saveError, not a hang', async () => {
    const store: KeyStore = { load: () => root, save: () => new Promise<boolean>(() => undefined) };
    const r = await createLicenceChecker({ transport: centre2(), keyStore: store, product: 'hotel', clientId: 'c-1', now: () => now, storeTimeoutMs: 20 }).check();
    expect(r.decision.action).toBe('grant');
    expect((r.saveError as Error).message).toMatch(/timed out/);
  });

  it('timer values are bounded: 0, NaN, huge and strings fall back instead of firing at once or never', async () => {
    const slow: KeyStore = { load: async () => (await new Promise((r) => setTimeout(r, 30)), root), save: () => true };
    for (const bad of [0, -5, NaN, 'x' as unknown as number]) {
      expect(await saveKeySet(slow, A, { timeoutMs: bad })).toBe('saved'); // default 15 s, not 0 ms
    }
    expect(await saveKeySet(slow, A, { timeoutMs: 1e12 })).toBe('saved'); // clamped to 2^31-1, not an instant timeout
  });

  it('a 200 with an unknown shape from /v1/keys is an outage and counts toward the alarm', async () => {
    const transport = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => (req.path.startsWith('/v1/keys') ? ok({}) : centre2()(req));
    const checker = createLicenceChecker({ transport, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now, alarmAfterUnavailable: 2 });
    const a = (await checker.check()).decision;
    expect(a).toMatchObject({ action: 'hold', alarm: false });
    expect((await checker.check()).decision).toMatchObject({ action: 'hold', alarm: true });
  });

  it('5xx on /v1/keys three times in a row raises the alarm', async () => {
    const transport = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => (req.path.startsWith('/v1/keys') ? err(503) : centre2()(req));
    const checker = createLicenceChecker({ transport, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now });
    expect((await checker.check()).decision.alarm).toBe(false);
    expect((await checker.check()).decision.alarm).toBe(false);
    expect((await checker.check()).decision).toMatchObject({ action: 'hold', alarm: true });
  });

  it('a signed result:error (outage) keeps counting; it does not reset', async () => {
    const transport = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => {
      if (req.path.startsWith('/v1/keys')) return ok({ keySets: [set2] });
      const body = JSON.parse(req.body!) as { clientId: string; nonce: string };
      const payload = { type: 'license_check', product: 'hotel', client_id: body.clientId, installation_id: null, nonce: body.nonce, result: 'error', subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null, error_code: 'internal', issued_at: '2026-12-21T10:00:00.000Z', expires_at: '2026-12-21T10:10:00.000Z' } as LicenseCheckPayload;
      return ok({ signed: signLicenseCheck(payload, s2) });
    };
    const checker = createLicenceChecker({ transport, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now, alarmAfterUnavailable: 2 });
    expect((await checker.check()).decision).toMatchObject({ action: 'hold', alarm: false });
    expect((await checker.check()).decision).toMatchObject({ action: 'hold', alarm: true });
  });
});

/** A minimal active-answer centre for the cases above. */
function centre2() {
  return async (req: { method: 'GET' | 'POST'; path: string; body?: string }): Promise<TransportResponse> => {
    if (req.path.startsWith('/v1/keys')) return ok({ keySets: [set2] });
    const body = JSON.parse(req.body!) as { clientId: string; nonce: string };
    const payload = { type: 'license_check', product: 'hotel', client_id: body.clientId, installation_id: null, nonce: body.nonce, result: 'active', subscription_status: 'active', modules: ['pos'], limits: {}, current_period_end: '2026-12-31T00:00:00.000Z', grace_until: '2027-01-07T00:00:00.000Z', error_code: null, issued_at: '2026-12-21T10:00:00.000Z', expires_at: '2026-12-21T10:10:00.000Z' } as LicenseCheckPayload;
    return ok({ signed: signLicenseCheck(payload, s2) });
  };
}

describe('wait values and causes', () => {
  it('a branded backoff cannot carry a wait outside [0, 24 h]', () => {
    const mk = (retryAfterMs: unknown) => Object.assign(new Error('x'), { licenceError: 'backoff', retryAfterMs });
    expect(decideError(mk(1e15))).toMatchObject({ retryAfterMs: 86_400_000 });
    expect(decideError(mk(Infinity))).toMatchObject({ retryAfterMs: null });
    expect(decideError(mk(-5))).toMatchObject({ retryAfterMs: 0 });
    for (const bad of ['5000', NaN, null, undefined, {}]) expect(decideError(mk(bad))).toMatchObject({ retryAfterMs: null });
    expect(new LicenceBackoff(1e15).retryAfterMs).toBe(86_400_000);
    expect(new LicenceBackoff(-1).retryAfterMs).toBe(0);
    expect(new LicenceBackoff(NaN).retryAfterMs).toBeNull();
    expect(new LicenceBackoff(null).retryAfterMs).toBeNull();
  });

  it('the cause of an outage reaches the decision', () => {
    const raw = new TypeError('fetch failed');
    expect(decideError(new LicenceUnavailable('x', { cause: raw }))).toEqual({ action: 'hold', alarm: false, cause: { name: 'TypeError', message: 'fetch failed' } });
    expect('cause' in decideError(new LicenceUnavailable('x'))).toBe(false);
  });

  it('a transport that keeps failing raises the alarm on the third outage in a row; an answer resets it', async () => {
    let broken = true;
    const transport = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => {
      if (broken) throw new TypeError('boom');
      return centre2()(req);
    };
    const checker = createLicenceChecker({ transport, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now });
    const fail = async () => checker.decideError(await checker.check().catch((e: unknown) => e));
    const first = await fail();
    expect(first).toMatchObject({ action: 'hold', alarm: false });
    expect((first.cause as { message: string }).message).toBe('boom');
    expect((await fail()).alarm).toBe(false);
    expect((await fail()).alarm).toBe(true);
    broken = false;
    expect((await checker.check()).decision.action).toBe('grant');
    broken = true;
    expect((await fail()).alarm).toBe(false);
  });

  it('a refusal or a backoff does not count as an outage', async () => {
    const checker = createLicenceChecker({ transport: async () => err(429, '', '5'), keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now, alarmAfterUnavailable: 1 });
    const d = checker.decideError(await checker.check().catch((e: unknown) => e));
    expect(d).toEqual({ action: 'hold', alarm: false, retryAfterMs: 5000 });
  });
});

describe('round four', () => {
  const never = () => new Promise<boolean>(() => undefined);
  const A2: KeySet = { issued_at: '2026-12-20T00:00:00Z', keys: next.keys };

  it('a stuck store chain cannot delay a close: the decision comes after one outer timeout, not six', async () => {
    const suspended = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => {
      if (req.path.startsWith('/v1/keys')) return ok({ keySets: [set2] });
      const body = JSON.parse(req.body!) as { clientId: string; nonce: string };
      const payload = { type: 'license_check', product: 'hotel', client_id: body.clientId, installation_id: null, nonce: body.nonce, result: 'suspended', subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null, error_code: null, issued_at: '2026-12-21T10:00:00.000Z', expires_at: '2026-12-21T10:10:00.000Z' } as LicenseCheckPayload;
      return ok({ signed: signLicenseCheck(payload, s2) });
    };
    const stuck: KeyStore = { load: () => root, save: never };
    const checker = createLicenceChecker({ transport: suspended, keyStore: stuck, product: 'hotel', clientId: 'c-1', now: () => now, storeTimeoutMs: 100 });
    const first = await checker.check(); // its save hangs
    const t0 = Date.now();
    const second = await checker.check(); // behind the stuck chain
    const took = Date.now() - t0;
    expect(first.decision.action).toBe('close');
    expect(second.decision.action).toBe('close');
    // the outer wait is one timeout per check (the inner save has 6): the message tells which one fired
    expect((second.saveError as Error).message).toMatch(/save \(outer\) timed out after 100 ms/);
    expect(took).toBeLessThan(400); // the inner wait would be 600
  });

  it('a cause carries only name, message and code: no request config or token', () => {
    const axiosLike = Object.assign(new Error('Request failed'), { code: 'ECONNRESET', config: { headers: { Authorization: 'Bearer SECRET' } }, response: { data: 'x' } });
    const d = createLicenceChecker({ transport: async () => { throw axiosLike; }, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now });
    return d.check().catch((e: unknown) => {
      const decision = d.decideError(e);
      expect(decision.cause).toEqual({ name: 'Error', message: 'Request failed', code: 'ECONNRESET' });
      expect(JSON.stringify(decision)).not.toMatch(/SECRET|Authorization/);
    });
  });

  it('safeCause copes with non-errors', () => {
    expect(safeCause('boom')).toEqual({ name: 'string', message: 'boom' });
    expect(safeCause(null)).toEqual({ name: 'object', message: 'null' });
    expect(safeCause({ message: 5, name: 7 })).toEqual({ name: 'Error', message: '' });
  });

  it('validation: 0, NaN and strings give the default for storeTimeoutMs and alarmAfterUnavailable', async () => {
    for (const bad of [0, NaN, 'x' as unknown as number, -1]) {
      const slowLoad: KeyStore = { load: async () => (await new Promise((r) => setTimeout(r, 30)), root), save: () => true };
      const r = await createLicenceChecker({ transport: centre2(), keyStore: slowLoad, product: 'hotel', clientId: 'c-1', now: () => now, storeTimeoutMs: bad }).check();
      expect(r.decision.action).toBe('grant'); // not an instant timeout
    }
    const broken = async () => { throw new TypeError('x'); };
    const mk = (n: unknown) => createLicenceChecker({ transport: broken, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now, alarmAfterUnavailable: n as number });
    for (const bad of [0, NaN, 'x', -2]) {
      const c = mk(bad);
      const alarms: boolean[] = [];
      for (let i = 0; i < 3; i++) alarms.push(c.decideError(await c.check().catch((e: unknown) => e)).alarm);
      expect(alarms).toEqual([false, false, true]); // default 3
    }
  });

  it('a /v1/keys page above the per-page limit is an outage', async () => {
    const many = Array.from({ length: 101 }, () => set2);
    const transport = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => (req.path.startsWith('/v1/keys') ? ok({ keySets: many }) : centre2()(req));
    const r = await createLicenceChecker({ transport, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now, alarmAfterUnavailable: 1 }).check();
    expect(r.decision).toMatchObject({ action: 'hold', alarm: true });
  });

  it('a signed result:error is an outage with a cause', async () => {
    const transport = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => {
      if (req.path.startsWith('/v1/keys')) return ok({ keySets: [set2] });
      const body = JSON.parse(req.body!) as { clientId: string; nonce: string };
      const payload = { type: 'license_check', product: 'hotel', client_id: body.clientId, installation_id: null, nonce: body.nonce, result: 'error', subscription_status: null, modules: [], limits: {}, current_period_end: null, grace_until: null, error_code: 'internal', issued_at: '2026-12-21T10:00:00.000Z', expires_at: '2026-12-21T10:10:00.000Z' } as LicenseCheckPayload;
      return ok({ signed: signLicenseCheck(payload, s2) });
    };
    const r = await createLicenceChecker({ transport, keyStore: createMemoryKeyStore(root), product: 'hotel', clientId: 'c-1', now: () => now }).check();
    expect(r.decision).toMatchObject({ action: 'hold', cause: { name: 'ServerError' } });
  });

  it('a branded error built elsewhere (another copy of the package) cannot smuggle a raw cause through decideError', () => {
    const axiosLike = Object.assign(new Error('Request failed'), { code: 'ECONNRESET', config: { headers: { Authorization: 'Bearer SECRET' } } });
    const foreign = Object.assign(new Error('x'), { licenceError: 'unavailable', cause: axiosLike });
    const d = decideError(foreign);
    expect(d.cause).toEqual({ name: 'Error', message: 'Request failed', code: 'ECONNRESET' });
    expect(JSON.stringify(d)).not.toMatch(/SECRET|Authorization/);
  });

  it('a store error returned as saveError is sanitised too', async () => {
    const leaky = Object.assign(new Error('disk'), { config: { headers: { Authorization: 'Bearer SECRET' } } });
    const store: KeyStore = { load: () => root, save: () => { throw leaky; } };
    const r = await createLicenceChecker({ transport: centre2(), keyStore: store, product: 'hotel', clientId: 'c-1', now: () => now }).check();
    expect(r.saveError).toEqual({ name: 'Error', message: 'disk' });
  });

  it('a save that answers nothing (undefined) is not "saved": it is a loud lost_race', async () => {
    const store = { load: () => root, save: () => undefined } as unknown as KeyStore;
    expect(await saveKeySet(store, A2)).toBe('lost_race');
    expect(await saveIfNewer(store, A2)).toBe(false);
    const r = await createLicenceChecker({ transport: centre2(), keyStore: store, product: 'hotel', clientId: 'c-1', now: () => now }).check();
    expect((r.saveError as { code: string }).code).toBe('save_lost_race');
  });

  it('a call that gave up waiting behind a stuck call never touches the store afterwards (cancelled)', async () => {
    let loads = 0;
    let saves = 0;
    const store: KeyStore = {
      load: () => (loads++, root),
      save: async () => {
        saves++;
        await new Promise((r) => setTimeout(r, 150)); // the first save is slow but finishes
        return true;
      },
    };
    const first = saveKeySet(store, A2).catch(() => 'x');
    const second = saveKeySet(store, A2, { timeoutMs: 10 }).catch((e: Error) => e.message); // gives up after 60 ms
    expect(await second).toMatch(/timed out/);
    await first;
    await new Promise((r) => setTimeout(r, 30));
    expect({ loads, saves }).toEqual({ loads: 1, saves: 1 }); // the abandoned second call did not run
  });

  it('safeCause goes one level into cause and no further; its exports are pinned', () => {
    const e = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', cause: new Error('deep') }) });
    expect(safeCause(e)).toEqual({ name: 'TypeError', message: 'fetch failed', cause: { name: 'Error', message: 'connect ECONNREFUSED', code: 'ECONNREFUSED' } });
    const s: SafeCause = safeCause(new Error('x')); // the type is exported
    expect(Object.keys(s).sort()).toEqual(['message', 'name']);
  });
});

