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
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
    this.name = 'LicenceRefusal';
  }
}

/** 429: try again later. `retryAfterMs` is null when the parent did not say. */
export class LicenceBackoff extends Error {
  constructor(readonly retryAfterMs: number | null) {
    super('licence server asked to back off');
    this.name = 'LicenceBackoff';
  }
}

/** No answer to trust (network, timeout, 5xx, a body that is not JSON): "I don't know". */
export class LicenceUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LicenceUnavailable';
  }
}

/** What a product's transport returns for one request. `retryAfter` is the raw Retry-After header. */
export interface TransportResponse {
  status: number;
  text: string;
  retryAfter?: string | null;
}

/** Retry-After as milliseconds: delta-seconds or an HTTP date; null when absent or unreadable. */
export function parseRetryAfter(value: string | null | undefined, now: Date = new Date()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed), 86_400) * 1000;
  // An HTTP date has letters; Date.parse would read '-5' or '1.5' as some year.
  if (!/[A-Za-z]/.test(trimmed)) return null;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now.getTime());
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

/** Where the trusted key set lives. The pinned root is the product's config and the first `load`. */
export interface KeyStore {
  load(): KeySet | Promise<KeySet>;
  save(next: KeySet): void | Promise<void>;
}

/**
 * Saves `next` only when it is strictly newer than the stored set, so two checks that finish out of
 * order cannot roll the trust back. Returns whether it saved. The check and the save are two steps:
 * a store shared by processes must make `save` itself atomic or ignore an older set.
 */
export async function saveIfNewer(store: KeyStore, next: KeySet): Promise<boolean> {
  const held = await store.load();
  if (!(parseUtc(next.issued_at) > parseUtc(held.issued_at))) return false;
  await store.save(next);
  return true;
}

export function createMemoryKeyStore(root: KeySet): KeyStore {
  let held = root;
  return { load: () => held, save: (next) => void (held = next) };
}

export type LicenceAction = 'grant' | 'close' | 'hold';

export interface LicenceDecision {
  action: LicenceAction;
  /** Worth a log line or an alert: something that should not happen on an honest network. */
  alarm: boolean;
  /** Set for a backoff: how long to wait, when the server said. */
  retryAfterMs?: number | null;
}

/**
 * One table. `close` only for a verified answer that says the licence is not active; an outage or an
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
  }
}

/** What a thrown transport error means: always hold. Only a refusal is an alarm. */
export function decideError(error: unknown): LicenceDecision {
  if (error instanceof LicenceRefusal) return { action: 'hold', alarm: true };
  if (error instanceof LicenceBackoff) return { action: 'hold', alarm: false, retryAfterMs: error.retryAfterMs };
  if (error instanceof LicenceUnavailable) return { action: 'hold', alarm: false };
  throw error;
}

export interface LicenceCheckerOptions {
  /** One HTTP request: auth, TLS, timeout and redirects are the product's. A network failure should throw LicenceUnavailable. */
  transport: (req: { method: 'GET' | 'POST'; path: string; body?: string }) => Promise<TransportResponse>;
  keyStore: KeyStore;
  product: string;
  clientId: string;
  installationId?: string | null;
  now?: () => Date;
  skewMs?: number;
}

export interface LicenceChecker {
  /**
   * One check. Resolves with the outcome and its decision; the key store is updated when a rotation was
   * followed. A transport error (LicenceRefusal, LicenceBackoff, LicenceUnavailable) propagates: pass it
   * to decideError.
   */
  check(): Promise<{ outcome: LicenseCheckOutcome; decision: LicenceDecision }>;
}

export function createLicenceChecker(options: LicenceCheckerOptions): LicenceChecker {
  const send = async (req: { method: 'GET' | 'POST'; path: string; body?: string }) =>
    classifyResponse(await options.transport(req), options.now?.());
  return {
    async check() {
      const held = await options.keyStore.load();
      const outcome = await checkLicense({
        request: (body) => send({ method: 'POST', path: '/v1/licenses/check', body: JSON.stringify(body) }),
        fetchKeys: (since) => send({ method: 'GET', path: `/v1/keys?since=${encodeURIComponent(since)}` }),
        keySet: held,
        product: options.product,
        clientId: options.clientId,
        installationId: options.installationId,
        now: options.now,
        skewMs: options.skewMs,
      });
      if (outcome.keySet !== held) await saveIfNewer(options.keyStore, outcome.keySet);
      return { outcome, decision: decide(outcome) };
    },
  };
}
