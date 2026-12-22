import { describe, expect, it } from 'vitest';
import {
  classifyResponse,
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
    for (const bad of [null, undefined, '', 'soon', '-5', '1.5']) expect(parseRetryAfter(bad)).toBeNull();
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
    expect(r.decision).toEqual({ action: 'hold', alarm: false });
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
});
