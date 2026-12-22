// Glue between checkLicense / walkKeyChain and a product's HTTP and storage: classifies the transport,
// keeps the trusted key set moving only forward, and turns an outcome into one decision.
// Spec: docs/plans/2026-12-22-licence-adapter-spec.md. Entry point: @platform/licensing/adapter.
// @author Ald1n <https://ald1n.com>
import { checkLicense, MAX_SETS_PER_PAGE, parseKeySetsResponse } from './hosted-check.js';
import type { LicenseCheckOutcome } from './hosted-check.js';
import { acceptTrustedTime } from './evaluate.js';
import type { VerifierMemory } from './evaluate.js';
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

export interface SafeCause {
  name: string;
  message: string;
  code?: string | number;
  /** One level of `cause` (for example `fetch failed` caused by ECONNREFUSED), sanitised the same way. */
  cause?: SafeCause;
}

/** Only name, message and code of an error: nothing a client library attached (config, headers, response). */
export function safeCause(e: unknown, depth = 1): SafeCause {
  if (typeof e !== 'object' || e === null) return { name: typeof e, message: String(e).slice(0, 200) };
  const r = e as { name?: unknown; message?: unknown; code?: unknown };
  const out: SafeCause = { name: typeof r.name === 'string' ? r.name : 'Error', message: typeof r.message === 'string' ? r.message.slice(0, 500) : '' };
  if (typeof r.code === 'string' || typeof r.code === 'number') out.code = r.code;
  const inner = (e as { cause?: unknown }).cause;
  if (depth > 0 && inner !== undefined && inner !== null) out.cause = safeCause(inner, depth - 1);
  return out;
}

/** No answer to trust (network, timeout, 5xx, a body that is not JSON): "I don't know". */
export class LicenceUnavailable extends Error {
  readonly licenceError = 'unavailable' as const;
  /**
   * `cause` is reduced to `{ name, message, code }`: a raw HTTP client error carries the request config, headers
   * and so the Authorization token, and this object goes to logs.
   */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: safeCause(options.cause) });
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
 * Retry-After as milliseconds in (0, 24 h]: whole seconds or an HTTP date (IMF-fixdate); null when
 * absent or anything else. The cap matters: a timer above 2^31-1 ms fires at once in Node, and a forged
 * answer must not be able to switch checks off for years.
 */
export function parseRetryAfter(value: string | null | undefined, now: Date = new Date()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  // 0 and a date in the past are "no usable wait": null, so the product's `?? default` applies and a 0 cannot become a tight loop.
  if (/^\d+$/.test(trimmed)) return Number(trimmed) > 0 ? Math.min(Number(trimmed) * 1000, MAX_RETRY_AFTER_MS) : null;
  if (!HTTP_DATE.test(trimmed)) return null;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at) || at <= now.getTime()) return null;
  return Math.min(at - now.getTime(), MAX_RETRY_AFTER_MS);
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
 * return `false` when it does not (another process won). A store shared by processes or wrappers MUST do the
 * comparison for real; a single-process store may return `true` after a plain write (calls on one store object are
 * serialised by saveKeySet).
 *
 * The stored set is the WHOLE `KeySet`, including the optional `expires_at`: a store that keeps only
 * `issued_at` and `keys` loses the expiry on the next `load`, and the trusted set then never expires.
 */
export interface KeyStore {
  load(): KeySet | Promise<KeySet>;
  save(next: KeySet, expectedIssuedAt: string): boolean | Promise<boolean>;
}

const chains = new WeakMap<KeyStore, Promise<unknown>>();
const MAX_SAVE_ATTEMPTS = 3;
/** The largest delay setTimeout honours; above it Node fires at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

export type SaveStatus = 'saved' | 'not_newer' | 'lost_race';

/** A usable timer length: an integer in [1, 2^31-1]: larger values are clamped, anything below 1 or not a number (0, NaN, a string) is the default. */
function timerMs(value: unknown, fallback: number): number {
  return typeof value === 'number' && value >= 1 ? Math.min(Math.floor(value), MAX_TIMER_MS) : fallback;
}

const memoryChains = new WeakMap<object, Promise<unknown>>();
const memoryPending = new WeakMap<object, number>();
/** Updates in the queue per store, the running one included (1 running + 7 waiting); past this they are dropped (they only lower a watermark to a later answer's time). */
export const MAX_PENDING_MEMORY_UPDATES = 8;

/**
 * Memory updates of one store run one after another; each one's timeout starts when IT starts, not when it was queued.
 * A timed-out update is not cancelled (it may still finish later, overlapping the next one), and with `timeoutMs`
 * `undefined` a stuck update blocks the queue for good: at most MAX_PENDING_MEMORY_UPDATES are queued (running one included), the rest are rejected.
 */
function queueMemoryUpdate(store: NonNullable<LicenceCheckerOptions['memoryStore']>, fn: (m: VerifierMemory) => VerifierMemory, timeoutMs: number | undefined): Promise<void> {
  const pending = memoryPending.get(store) ?? 0;
  if (pending >= MAX_PENDING_MEMORY_UPDATES) return Promise.reject(new Error('memory store update queue is full: an earlier update is stuck'));
  memoryPending.set(store, pending + 1);
  const prev = memoryChains.get(store) ?? Promise.resolve();
  const link = prev.then(() => withTimeout(Promise.resolve().then(() => store.update(fn)), timeoutMs, 'update', 'memory store'));
  const settled = link.catch(() => undefined).then(() => void memoryPending.set(store, (memoryPending.get(store) ?? 1) - 1));
  memoryChains.set(store, settled);
  return link;
}

function withTimeout<T>(work: T | Promise<T>, timeoutMs: number | undefined, what: string, subject = 'key store'): Promise<T> {
  if (timeoutMs === undefined) return Promise.resolve(work);
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${subject} ${what} timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([Promise.resolve(work), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Saves `next` only when it is strictly newer than the stored set, so two checks that finish out of
 * order cannot roll the trust back (a revoked key would be trusted again). Tells `saved`, `not_newer`
 * (nothing to do) and `lost_race` (the compare-and-save failed on every attempt: something else keeps writing).
 *
 * Calls on one store OBJECT run one after another, and the next call does not start until the previous call's
 * load and save calls have really finished, also after a timeout (a timeout only stops the caller from waiting;
 * a late `save` cannot land after a newer one). That does not cover two wrappers around the same storage, two
 * processes or two copies of this package: a shared store MUST implement the compare-and-save in `save`.
 * A lost race reloads and tries again, at most 3 times.
 *
 * `timeoutMs` (an integer in [1, 2^31-1]; omit for none) bounds each load and save, and the whole call, including the
 * wait behind earlier calls, at timeoutMs x 6 (3 attempts, a load and a save each). A store call that never settles
 * blocks the later calls on that store object, and the queue grows while it is stuck, until the process restarts:
 * fix the store. `check()` does not wait for this: it decides first and waits for the save at most one timeout.
 */
export function saveKeySet(store: KeyStore, next: KeySet, options: { timeoutMs?: number } = {}): Promise<SaveStatus> {
  const timeoutMs = options.timeoutMs === undefined ? undefined : timerMs(options.timeoutMs, 15_000);
  const underlying: Promise<unknown>[] = [];
  let cancelled = false;
  const guard = <T>(call: () => T | Promise<T>, what: string): Promise<T> => {
    const p = Promise.resolve().then(call);
    underlying.push(p.catch(() => undefined));
    return withTimeout(p, timeoutMs, what);
  };
  const run = async (): Promise<SaveStatus> => {
    for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt++) {
      if (cancelled) throw new Error('key store save cancelled: it waited too long behind another call');
      const held = await guard(() => store.load(), 'load');
      if (!(parseUtc(next.issued_at) > parseUtc(held.issued_at))) return 'not_newer';
      if ((await guard(() => store.save(next, held.issued_at), 'save')) === true) return 'saved'; // only an explicit true: undefined (a store that forgot to answer) is a loud lost_race
    }
    return 'lost_race';
  };
  const queued = (chains.get(store) ?? Promise.resolve()).then(run, run);
  chains.set(store, queued.then(() => Promise.all(underlying), () => Promise.all(underlying)).catch(() => undefined));
  const result = withTimeout(queued, timeoutMs === undefined ? undefined : Math.min(timeoutMs * 2 * MAX_SAVE_ATTEMPTS, MAX_TIMER_MS), 'save');
  result.catch(() => void (cancelled = true));
  return result;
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
      return { action: 'hold', alarm: outcome.detail !== 'fetch_failed' };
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
    return error.cause === undefined ? { action: 'hold', alarm: false } : { action: 'hold', alarm: false, cause: safeCause(error.cause) }; // also for a branded error built elsewhere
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
  /**
   * The product's licence verifier memory (the one it passes to evaluateLicense). When given, a check whose answer was
   * just verified (signature, product, client, nonce just sent, freshness; never a rejected answer or an error) calls
   * `update` with a function that lowers the `highestNow` watermark to that answer's signed `issued_at`
   * (acceptTrustedTime), so an honest user whose clock was wrong is not locked out.
   *
   * `update(fn)` MUST read, apply `fn` and write back as ONE atomic step (a transaction, or the same lock the product's
   * evaluate-and-save uses), and write the result DIRECTLY: not through a merge that keeps the larger value (that would
   * undo the lowering), and never from a copy loaded earlier (that would overwrite a revision evaluate just stored).
   * It runs in the background: `check()` and its decision never wait for it. A failure or a stall (bounded by
   * `storeTimeoutMs`) is passed to `onMemoryError`.
   */
  memoryStore?: { update(fn: (memory: VerifierMemory) => VerifierMemory): void | Promise<void> };
  onMemoryError?: (error: SafeCause) => void;
  product: string;
  clientId: string;
  installationId?: string | null;
  now?: () => Date;
  skewMs?: number;
  /**
   * Bounds each key store load and `check()`'s wait for the save, in ms: an integer in [1, 2^31-1], default 15000
   * (anything else gives the default); `null` switches it off, and with it the guarantee that a stuck store cannot delay a decision.
   * Worst case to a decision: one load plus one save wait, so 2 x timeout, plus the transport.
   */
  storeTimeoutMs?: number | null;
  /** After this many consecutive outages (an integer from 1, default 3; NaN gives the default) `checker.decideError` and `check()` raise the alarm. */
  alarmAfterUnavailable?: number;
}

export interface LicenceChecker {
  /**
   * `decideError` plus a memory: the alarm is raised for the Nth consecutive outage, so a transport that is broken
   * (a bug in the product's code, a dead proxy) does not hold silently for ever. Any check that gets an answer resets it.
   */
  decideError(error: unknown): LicenceDecision;
  /**
   * Resolves (never rejects) when the memory updates queued so far have finished or timed out. `check()` does not wait
   * for them, so a short-lived process (a script, a cron run) must `await checker.flushMemory()` before it exits, or
   * the watermark lowering is lost.
   */
  flushMemory(): Promise<void>;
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
  const storeTimeoutMs = options.storeTimeoutMs === null ? undefined : timerMs(options.storeTimeoutMs, 15_000);
  const alarmAfter = timerMs(options.alarmAfterUnavailable, 3);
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
      let held: KeySet;
      try {
        held = await withTimeout(options.keyStore.load(), storeTimeoutMs, 'load');
      } catch (e) {
        // A store that fails or hangs is an outage like any other: hold, with the real error as the cause.
        throw new LicenceUnavailable('key store load failed', { cause: e });
      }
      // checkLicense (through walkKeyChain) reports a failed key fetch only as fetch_failed; keep the
      // real error here so a refusal is not mistaken for an outage.
      let keyError: unknown;
      const outcome = await checkLicense({
        request: (body) => send({ method: 'POST', path: '/v1/licenses/check', body: JSON.stringify(body) }),
        fetchKeys: async (since) => {
          try {
            const body = await send({ method: 'GET', path: `/v1/keys?since=${encodeURIComponent(since)}` });
            // A 200 that is not a key set list is the key source failing too (and counts as an outage).
            const sets = parseKeySetsResponse(body);
            if (sets === null || sets.length > MAX_SETS_PER_PAGE) keyError = new LicenceUnavailable('key source answered with an unknown shape');
            return body;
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
      // The decision never depends on the save, so it is made first and the save is waited for at most one
      // timeout (a stuck store chain cannot delay a `close`; the save carries on in the background).
      let decision = decide(outcome);
      if (keyError !== undefined && outcome.state === 'rejected' && outcome.detail === 'fetch_failed') {
        decision = track(keyError); // a bug in the key fetch is thrown, not swallowed
      } else if (outcome.state === 'outage') {
        // The centre answered that it cannot tell (result error): hold, and raise the alarm when it keeps saying so.
        decision = track(new LicenceUnavailable('licence server reports an error result', { cause: { name: 'ServerError', message: 'signed result: error' } }));
      } else {
        outages = 0;
      }
      let saveError: unknown;
      if (outcome.keySet !== held) {
        try {
          const saving = saveKeySet(options.keyStore, outcome.keySet, { timeoutMs: storeTimeoutMs });
          saving.catch(() => undefined); // a save abandoned by the outer wait must not become an unhandled rejection
          const status = await withTimeout(saving, storeTimeoutMs, 'save (outer)');
          if (status === 'lost_race') saveError = Object.assign(new Error('save_lost_race'), { code: 'save_lost_race' });
        } catch (e) {
          saveError = safeCause(e); // a store error may carry credentials or paths: name, message and code only
        }
      }
      if (options.memoryStore && outcome.state !== 'rejected') {
        const trusted = outcome.payload.issued_at;
        const store = options.memoryStore;
        queueMemoryUpdate(store, (m) => acceptTrustedTime(m, trusted), storeTimeoutMs).catch((e) => {
          try {
            options.onMemoryError?.(safeCause(e));
          } catch {
            /* a throwing callback must not become an unhandled rejection */
          }
        });
      }
      return saveError === undefined ? { outcome, decision } : { outcome, decision, saveError };
    },
    flushMemory: async () => {
      if (options.memoryStore) await (memoryChains.get(options.memoryStore) ?? Promise.resolve());
    },
  };
}
