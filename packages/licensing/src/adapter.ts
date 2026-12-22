// Glue between checkLicense / walkKeyChain and a product's HTTP and storage: classifies the transport,
// keeps the trusted key set moving only forward, and turns an outcome into one decision.
// Spec: docs/plans/2026-12-22-licence-adapter-spec.md. Entry point: @platform/licensing/adapter.
// @author Ald1n <https://ald1n.com>
import { checkLicense } from './hosted-check.js';
import type { LicenseCheckOutcome } from './hosted-check.js';
import type { KeySet } from './keyset.js';
import { parseUtc } from './timestamp.js';
import { isRecord } from './validate.js';

/** The parent understood and said no (401, 403, any other 4xx): an alarm, never a verdict on the licence. */
export class LicenceRefusal extends Error {
  /** Brand for duck typing: `instanceof` fails when two copies of the package are loaded. */
  readonly licenceError = 'refusal' as const;
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
    this.name = 'LicenceRefusal';
  }
}

const MAX_RETRY_AFTER_MS = 86_400_000;

/** A wait in milliseconds from anything: a finite number clamped to [0, 24 h], otherwise null. */
function clampWait(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, 0), MAX_RETRY_AFTER_MS) : null;
}

/** 429: try again later. `retryAfterMs` is null when the parent did not say, else within [0, 24 h]. */
export class LicenceBackoff extends Error {
  readonly licenceError = 'backoff' as const;
  readonly retryAfterMs: number | null;
  constructor(retryAfterMs: number | null) {
    super('licence server asked to back off');
    this.retryAfterMs = clampWait(retryAfterMs);
    this.name = 'LicenceBackoff';
  }
}

/** No answer to trust (network, timeout, 5xx, a body that is not JSON): "I don't know". */
export class LicenceUnavailable extends Error {
  readonly licenceError = 'unavailable' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LicenceUnavailable';
  }
}

type Branded = { licenceError: 'refusal' | 'backoff' | 'unavailable' };
const isLicenceError = (e: unknown): e is Error & Branded =>
  e instanceof Error && ['refusal', 'backoff', 'unavailable'].includes((e as Partial<Branded>).licenceError as string);

/** What a product's transport returns for one request. `retryAfter` is the raw Retry-After header. */
export interface TransportResponse {
  status: number;
  text: string;
  retryAfter?: string | null;
}

const HTTP_DATE = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Retry-After as milliseconds, never above 24 h (and 0 for "now" or a date in the past: the product should keep its
 * own lower bound so a 0 does not become a tight loop): whole seconds or an HTTP date (IMF-fixdate); null when
 * absent or anything else. The cap matters: a timer above 2^31-1 ms fires at once in Node, and a forged
 * answer must not be able to switch checks off for years.
 */
export function parseRetryAfter(value: string | null | undefined, now: Date = new Date()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, MAX_RETRY_AFTER_MS);
  if (!HTTP_DATE.test(trimmed)) return null;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.min(Math.max(0, at - now.getTime()), MAX_RETRY_AFTER_MS);
}

/**
 * The parsed JSON of a 2xx answer; a throw for everything else: 401/403 and other 4xx LicenceRefusal,
 * 429 LicenceBackoff, 5xx, 3xx and unreadable bodies LicenceUnavailable. The body is parsed here, with
 * this realm's JSON.
 */
export function classifyResponse(res: TransportResponse, now?: Date): unknown {
  const { status } = res;
  if (status >= 200 && status < 300) {
    try {
      return JSON.parse(res.text) as unknown;
    } catch {
      throw new LicenceUnavailable('licence server answered with a body that is not JSON');
    }
  }
  if (status === 429) throw new LicenceBackoff(parseRetryAfter(res.retryAfter, now));
  if (status >= 400 && status < 500) {
    let code: string | null = null;
    try {
      const body: unknown = JSON.parse(res.text);
      if (isRecord(body) && typeof body.code === 'string') code = body.code;
    } catch {
      /* a refusal without a readable body is still a refusal */
    }
    throw new LicenceRefusal(status, code, `licence server refused the request (HTTP ${status})`);
  }
  throw new LicenceUnavailable(`licence server answered unexpectedly (HTTP ${status})`);
}

/**
 * Where the trusted key set lives. The pinned root is the product's config and the first `load`.
 * `save` is a compare-and-save: it MUST write only if the stored set still has `expectedIssuedAt`, and
 * return `false` when it does not (another process won). A store that returns nothing is taken to have
 * saved, which is only safe with a single process (saveIfNewer serialises calls per store object).
 */
export interface KeyStore {
  load(): KeySet | Promise<KeySet>;
  save(next: KeySet, expectedIssuedAt: string): boolean | void | Promise<boolean | void>;
}

const chains = new WeakMap<KeyStore, Promise<unknown>>();
const MAX_SAVE_ATTEMPTS = 3;

export type SaveStatus = 'saved' | 'not_newer' | 'lost_race';

function withTimeout<T>(work: T | Promise<T>, timeoutMs: number | undefined, what: string): Promise<T> {
  if (timeoutMs === undefined) return Promise.resolve(work);
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`key store ${what} timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([Promise.resolve(work), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Saves `next` only when it is strictly newer than the stored set, so two checks that finish out of
 * order cannot roll the trust back (a revoked key would be trusted again). Tells `saved`, `not_newer`
 * (nothing to do) and `lost_race` (the compare-and-save failed on every attempt: something else keeps writing).
 *
 * Calls on one store OBJECT run one after another. That does not cover two wrappers around the same
 * storage, two processes or two copies of this package: a shared store MUST implement the compare-and-save in
 * `save`. A lost race reloads and tries again, at most 3 times. `timeoutMs` bounds each load and save, so a
 * store that never answers cannot block every later check (the hung call itself cannot be cancelled).
 */
export function saveKeySet(store: KeyStore, next: KeySet, options: { timeoutMs?: number } = {}): Promise<SaveStatus> {
  const run = async (): Promise<SaveStatus> => {
    for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt++) {
      const held = await withTimeout(store.load(), options.timeoutMs, 'load');
      if (!(parseUtc(next.issued_at) > parseUtc(held.issued_at))) return 'not_newer';
      if ((await withTimeout(store.save(next, held.issued_at), options.timeoutMs, 'save')) !== false) return 'saved';
    }
    return 'lost_race';
  };
  const queued = (chains.get(store) ?? Promise.resolve()).then(run, run);
  chains.set(store, queued.catch(() => undefined));
  return queued;
}

/** `saveKeySet` as a boolean: whether it saved. */
export async function saveIfNewer(store: KeyStore, next: KeySet, options: { timeoutMs?: number } = {}): Promise<boolean> {
  return (await saveKeySet(store, next, options)) === 'saved';
}

export function createMemoryKeyStore(root: KeySet): KeyStore {
  let held = root;
  return {
    load: () => held,
    save: (next, expectedIssuedAt) => {
      if (held.issued_at !== expectedIssuedAt) return false;
      held = next;
      return true;
    },
  };
}

export type LicenceAction = 'grant' | 'close' | 'hold';

export interface LicenceDecision {
  action: LicenceAction;
  /** Worth a log line or an alert: something that should not happen on an honest network. */
  alarm: boolean;
  /** Set for a backoff: how long to wait, when the server said (within [0, 24 h]). */
  retryAfterMs?: number | null;
  /** The underlying error of an outage (for example the raw network error the transport threw), for the log. */
  cause?: unknown;
}

/**
 * One table. The grace period is not part of it: `payload.grace_until` and the dates are in
 * `outcome.payload`, and what `close` does about them is the product's. `close` only for a verified answer that says the licence is not active; an outage or an
 * answer that cannot be trusted never closes and never opens (hold the last known state).
 */
export function decide(outcome: LicenseCheckOutcome): LicenceDecision {
  switch (outcome.state) {
    case 'active':
      return { action: 'grant', alarm: false };
    case 'inactive':
      return { action: 'close', alarm: false };
    case 'outage':
      return { action: 'hold', alarm: false };
    case 'rejected':
      return { action: 'hold', alarm: !(outcome.reason === 'unknown_key' && outcome.detail === 'fetch_failed') };
    default:
      // A state this version does not know (a newer kit, a bug): never close or open on it.
      return { action: 'hold', alarm: true };
  }
}

/** What a thrown transport error means: always hold. Only a refusal is an alarm. */
export function decideError(error: unknown): LicenceDecision {
  if (isLicenceError(error)) {
    if (error.licenceError === 'refusal') return { action: 'hold', alarm: true };
    if (error.licenceError === 'backoff') {
      // Clamped again here: a branded object from another copy (or forged) is not trusted to be in range.
      return { action: 'hold', alarm: false, retryAfterMs: clampWait((error as { retryAfterMs?: unknown }).retryAfterMs) };
    }
    return error.cause === undefined ? { action: 'hold', alarm: false } : { action: 'hold', alarm: false, cause: error.cause };
  }
  throw error; // not ours: a bug, not an outage
}

export interface LicenceCheckerOptions {
  /**
   * One HTTP request: auth, TLS, timeout and redirects are the product's. Whatever it throws that is not already a
   * Licence* error is wrapped as LicenceUnavailable with the original as `cause` (it reaches `decision.cause`).
   */
  transport: (req: { method: 'GET' | 'POST'; path: string; body?: string }) => Promise<TransportResponse>;
  keyStore: KeyStore;
  product: string;
  clientId: string;
  installationId?: string | null;
  now?: () => Date;
  skewMs?: number;
  /** Bounds each key store load and save, in ms. Default 15000; 0 or less switches it off. */
  storeTimeoutMs?: number;
  /** After this many consecutive outages (default 3) `decideError` and `check()` raise the alarm. */
  alarmAfterUnavailable?: number;
}

export interface LicenceChecker {
  /**
   * `decideError` plus a memory: the alarm is raised for the Nth consecutive outage, so a transport that is broken
   * (a bug in the product's code, a dead proxy) does not hold silently for ever. Any check that gets an answer resets it.
   */
  decideError(error: unknown): LicenceDecision;
  /**
   * One check. Resolves with the outcome and its decision; the key store is updated when a rotation was
   * followed, and a store failure then comes back as `saveError` instead of losing the decision (a
   * legitimate `close` must still close); a save that lost the race on every attempt is `saveError` with code
   * `save_lost_race`. Transport errors (LicenceRefusal, LicenceBackoff,
   * LicenceUnavailable) propagate: pass them to decideError. A raw error thrown by the transport (a
   * network failure) is wrapped as LicenceUnavailable; the key fetch is classified the same way, so a
   * 401/403 on /v1/keys is an alarm and a 429 carries its retryAfterMs.
   */
  check(): Promise<{ outcome: LicenseCheckOutcome; decision: LicenceDecision; saveError?: unknown }>;
}

export function createLicenceChecker(options: LicenceCheckerOptions): LicenceChecker {
  const storeTimeoutMs = options.storeTimeoutMs === undefined ? 15_000 : options.storeTimeoutMs > 0 ? options.storeTimeoutMs : undefined;
  const alarmAfter = options.alarmAfterUnavailable ?? 3;
  let outages = 0;
  const track = (error: unknown): LicenceDecision => {
    const decision = decideError(error);
    if (isLicenceError(error) && error.licenceError === 'unavailable') {
      outages++;
      if (outages >= alarmAfter) return { ...decision, alarm: true };
    }
    return decision;
  };
  const send = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) => {
    let res: TransportResponse;
    try {
      res = await options.transport(req);
    } catch (e) {
      if (isLicenceError(e)) throw e;
      throw new LicenceUnavailable(`licence transport failed (${(e as Error)?.name ?? 'error'})`, { cause: e });
    }
    return classifyResponse(res, options.now?.());
  };
  return {
    decideError: track,
    async check() {
      const held = await withTimeout(options.keyStore.load(), storeTimeoutMs, 'load');
      // checkLicense (through walkKeyChain) reports a failed key fetch only as fetch_failed; keep the
      // real error here so a refusal is not mistaken for an outage.
      let keyError: unknown;
      const outcome = await checkLicense({
        request: (body) => send({ method: 'POST', path: '/v1/licenses/check', body: JSON.stringify(body) }),
        fetchKeys: async (since) => {
          try {
            return await send({ method: 'GET', path: `/v1/keys?since=${encodeURIComponent(since)}` });
          } catch (e) {
            keyError = e;
            throw e;
          }
        },
        keySet: held,
        product: options.product,
        clientId: options.clientId,
        installationId: options.installationId,
        now: options.now,
        skewMs: options.skewMs,
      });
      let saveError: unknown;
      if (outcome.keySet !== held) {
        try {
          const status = await saveKeySet(options.keyStore, outcome.keySet, { timeoutMs: storeTimeoutMs });
          if (status === 'lost_race') saveError = Object.assign(new Error('save_lost_race'), { code: 'save_lost_race' });
        } catch (e) {
          saveError = e;
        }
      }
      let decision = decide(outcome);
      if (keyError !== undefined && outcome.state === 'rejected' && outcome.detail === 'fetch_failed') {
        decision = track(keyError); // a bug in the key fetch is thrown, not swallowed
      } else {
        outages = 0;
      }
      return saveError === undefined ? { outcome, decision } : { outcome, decision, saveError };
    },
  };
}
