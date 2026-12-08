import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadVectors } from '../../test/vectors.js';
import { FiscalProviderError, isFiscalProviderError } from '../errors.js';
import type { FiscalInvoiceRequest, PfrEndpoint } from '../types.js';
import { PfrHttpProvider } from './http-provider.js';

interface RequestCase {
  name: string;
  request: FiscalInvoiceRequest;
  http: { method: string; url: string; headers: Record<string, string>; body: string };
}

interface ResponseCase {
  name: string;
  status: number;
  body: string | null;
  expected: {
    result?: unknown;
    error?: { retryable: boolean; errorCode: string | number; httpStatus: number; message: string };
  };
}

const vectors = loadVectors();
const endpoint = vectors.endpoint;
const requestCases = vectors.requests as unknown as RequestCase[];
const responseCases = vectors.responses as unknown as ResponseCase[];

// Any valid request will do for the response vectors; the first recorded one is reused.
const sampleRequest = requestCases[0].request;

const realEndpoint: PfrEndpoint = { baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey };

function respondWith(c: ResponseCase): typeof fetch {
  return (async () => new Response(c.body, { status: c.status })) as typeof fetch;
}

/** Runs the call and returns the thrown error (or undefined) plus the result (or undefined). */
async function outcome(provider: PfrHttpProvider, ep: PfrEndpoint = realEndpoint) {
  try {
    return { result: await provider.issueInvoice(ep, sampleRequest), error: undefined };
  } catch (error) {
    return { result: undefined, error: error as FiscalProviderError };
  }
}

describe('PfrHttpProvider', () => {
  it('sends the recorded method, url, headers and body for every requests vector', async () => {
    expect(requestCases.length).toBeGreaterThanOrEqual(8);
    for (const c of requestCases) {
      const calls: { url: string; init: RequestInit }[] = [];
      const fetchFn = (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ invoiceNumber: 'X' }), { status: 200 });
      }) as unknown as typeof fetch;
      await new PfrHttpProvider({ fetchFn }).issueInvoice(realEndpoint, c.request);
      expect(calls, c.name).toHaveLength(1);
      expect(calls[0].url, c.name).toBe(c.http.url);
      expect(calls[0].init.method, c.name).toBe(c.http.method);
      expect(calls[0].init.headers, c.name).toEqual(c.http.headers);
      // The body is compared as a string: key order and non-ASCII bytes are part of the wire format.
      expect(calls[0].init.body, c.name).toBe(c.http.body);
    }
  });

  it('maps every recorded response to the recorded result or error', async () => {
    expect(responseCases.length).toBeGreaterThanOrEqual(12);
    let results = 0;
    let errors = 0;
    for (const c of responseCases) {
      const { result, error } = await outcome(new PfrHttpProvider({ fetchFn: respondWith(c) }));
      if (c.expected.result !== undefined) {
        results++;
        expect(error, c.name).toBeUndefined();
        expect(result, c.name).toEqual(c.expected.result);
      } else {
        errors++;
        const want = c.expected.error!;
        expect(isFiscalProviderError(error), c.name).toBe(true);
        expect(
          {
            retryable: error!.retryable,
            errorCode: error!.errorCode,
            httpStatus: error!.httpStatus,
            message: error!.message,
          },
          c.name
        ).toEqual(want);
      }
    }
    // Both arms must have run, or a broken discriminator would leave one of them unchecked.
    expect(results).toBeGreaterThanOrEqual(5);
    expect(errors).toBeGreaterThanOrEqual(9);
  });

  it('a rejected fetch is NETWORK_ERROR and retryable', async () => {
    const fetchFn = (async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:9000');
    }) as unknown as typeof fetch;
    const { error } = await outcome(new PfrHttpProvider({ fetchFn }));
    expect(isFiscalProviderError(error)).toBe(true);
    expect(error!.errorCode).toBe('NETWORK_ERROR');
    expect(error!.retryable).toBe(true);
    expect(error!.message).toBe('connect ECONNREFUSED 127.0.0.1:9000');

    const nonError = (async () => {
      throw 'boom';
    }) as unknown as typeof fetch;
    const second = await outcome(new PfrHttpProvider({ fetchFn: nonError }));
    expect(second.error!.message).toBe('Unknown fiscal provider network error');
    expect(second.error!.retryable).toBe(true);
  });

  it('aborts after timeoutMs and reports NETWORK_ERROR, retryable', async () => {
    // This fetch never settles by itself; only the provider's abort signal can end it. A missing
    // signal rejects with a distinct sentinel instead of a TypeError that would look like a pass.
    const fetchFn = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (!(init.signal instanceof AbortSignal)) {
          reject(new Error('SENTINEL: no abort signal was passed to fetch'));
          return;
        }
        init.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')));
      })) as unknown as typeof fetch;
    const started = Date.now();
    const { error } = await outcome(new PfrHttpProvider({ timeoutMs: 20, fetchFn }));
    const elapsed = Date.now() - started;
    expect(error!.message).toBe('The operation was aborted');
    expect(error!.errorCode).toBe('NETWORK_ERROR');
    expect(error!.retryable).toBe(true);
    // It waited for the timer: neither an immediate rejection nor a hang passes.
    expect(elapsed).toBeGreaterThanOrEqual(15);
    expect(elapsed).toBeLessThan(2000);
  });

  it('refuses an endpoint without baseUrl or apiKey before any fetch', async () => {
    const cases = [
      { baseUrl: null, apiKey: endpoint.apiKey },
      { baseUrl: endpoint.baseUrl, apiKey: undefined },
    ];
    for (const ep of cases) {
      let called = 0;
      const fetchFn = (async () => {
        called++;
        return new Response('{}');
      }) as unknown as typeof fetch;
      const { error } = await outcome(new PfrHttpProvider({ fetchFn }), ep);
      expect(called).toBe(0);
      expect(isFiscalProviderError(error)).toBe(true);
      expect(error!.retryable).toBe(false);
      expect(error!.errorCode).toBe('PROFILE_INCOMPLETE');
      expect(error!.message).toBe('PFR endpoint is missing baseUrl or apiKey');
    }
  });

  it('never puts the api key in an error message or a result', async () => {
    const outcomes: unknown[] = [];
    const record = ({ result, error }: Awaited<ReturnType<typeof outcome>>) =>
      // JSON.stringify drops an Error's message, so it is added by hand.
      outcomes.push(error ? { ...error, message: error.message } : result);

    for (const c of responseCases) {
      record(await outcome(new PfrHttpProvider({ fetchFn: respondWith(c) })));
    }
    const failing = (async () => {
      throw new Error('connection refused');
    }) as unknown as typeof fetch;
    record(await outcome(new PfrHttpProvider({ fetchFn: failing })));
    // The profile-incomplete errors are the likeliest place to echo the endpoint back.
    record(await outcome(new PfrHttpProvider(), { baseUrl: null, apiKey: endpoint.apiKey }));
    record(await outcome(new PfrHttpProvider(), { baseUrl: '', apiKey: endpoint.apiKey }));

    expect(outcomes.length).toBe(responseCases.length + 3);
    for (const o of outcomes) {
      expect(JSON.stringify(o)).not.toContain(endpoint.apiKey);
    }
  });

  it('keeps a numeric errorCode from the device a number', async () => {
    const c = responseCases.find((r) => r.name === 'error-422-numeric-code')!;
    const { error } = await outcome(new PfrHttpProvider({ fetchFn: respondWith(c) }));
    expect(error!.errorCode).toBe(2100);
    expect(typeof error!.errorCode).toBe('number');
  });

  // 0.1.1 (SPEC section 6): a 2xx answer counts as a success only when it carries an
  // invoice number. Retrying would be unsafe -- the device may have signed -- so it is terminal.
  const expectInvalidBody = (error: FiscalProviderError | undefined, status: number) => {
    expect(isFiscalProviderError(error)).toBe(true);
    expect(error!.retryable).toBe(false);
    expect(error!.errorCode).toBe('INVALID_RESPONSE_BODY');
    expect(error!.httpStatus).toBe(status);
  };

  it('rejects a 2xx without an invoice number as a non-retryable INVALID_RESPONSE_BODY', async () => {
    for (const status of [200, 201]) {
      for (const body of ['{}', '{"invoiceNumber":""}', '{"invoiceNumber":"  "}', '{"invoiceNumber":123}']) {
        const fetchFn = (async () => new Response(body, { status })) as unknown as typeof fetch;
        const { result, error } = await outcome(new PfrHttpProvider({ fetchFn }));
        expect(result, `${status} ${body}`).toBeUndefined();
        expectInvalidBody(error, status);
      }
    }
  });

  it('rejects a 2xx body that is not an object', async () => {
    for (const body of ['5', '[]', '"x"']) {
      const fetchFn = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
      const { result, error } = await outcome(new PfrHttpProvider({ fetchFn }));
      expect(result, body).toBeUndefined();
      expectInvalidBody(error, 200);
    }
  });

  it('rejects a 2xx with body null as a non-retryable INVALID_RESPONSE_BODY', async () => {
    const fetchFn = (async () => new Response('null', { status: 200 })) as unknown as typeof fetch;
    const { error } = await outcome(new PfrHttpProvider({ fetchFn }));
    expectInvalidBody(error, 200);
  });

  it('strips a trailing slash from baseUrl', async () => {
    const cases: [string, string][] = [
      ['http://127.0.0.1:9000/', 'http://127.0.0.1:9000/api/invoices'],
      ['http://127.0.0.1:9000//', 'http://127.0.0.1:9000/api/invoices'],
      // A path in the base URL is kept; only the trailing slashes go.
      ['http://127.0.0.1:9000/pfr/', 'http://127.0.0.1:9000/pfr/api/invoices'],
    ];
    for (const [baseUrl, want] of cases) {
      const urls: string[] = [];
      const fetchFn = (async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify({ invoiceNumber: 'X' }), { status: 200 });
      }) as unknown as typeof fetch;
      await new PfrHttpProvider({ fetchFn }).issueInvoice(
        { baseUrl, apiKey: endpoint.apiKey },
        sampleRequest
      );
      expect(urls, baseUrl).toEqual([want]);
    }
  });

  it('trims a padded baseUrl before stripping slashes', async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ invoiceNumber: 'X' }), { status: 200 });
    }) as unknown as typeof fetch;
    for (const baseUrl of ['  https://pfr.example/pfr/  ', '\thttps://pfr.example/pfr\n']) {
      await new PfrHttpProvider({ fetchFn }).issueInvoice(
        { baseUrl, apiKey: endpoint.apiKey },
        sampleRequest
      );
    }
    expect(urls).toEqual([
      'https://pfr.example/pfr/api/invoices',
      'https://pfr.example/pfr/api/invoices',
    ]);
  });

  it('rejects a baseUrl with no address with its own message, even without an apiKey', async () => {
    for (const baseUrl of ['/', '///', '  ', ' // ', '/ /', '/\t/']) {
      for (const apiKey of [endpoint.apiKey, undefined]) {
        let called = 0;
        const fetchFn = (async () => {
          called++;
          return new Response('{}');
        }) as unknown as typeof fetch;
        const { error } = await outcome(new PfrHttpProvider({ fetchFn }), { baseUrl, apiKey });
        const label = JSON.stringify(baseUrl);
        expect(called, label).toBe(0);
        expect(isFiscalProviderError(error), label).toBe(true);
        expect(error!.message, label).toBe(
          'PFR endpoint baseUrl has no address; set it to the PFR device URL'
        );
        expect(error!.retryable, label).toBe(false);
        expect(error!.errorCode, label).toBe('PROFILE_INCOMPLETE');
        expect(error!.httpStatus, label).toBeUndefined();
      }
    }
  });

  it('keeps the legacy message for an unset baseUrl', async () => {
    // undefined is not in the type but arrives at runtime from untyped callers.
    for (const baseUrl of [null, '', undefined as unknown as null]) {
      const { error } = await outcome(new PfrHttpProvider(), { baseUrl, apiKey: endpoint.apiKey });
      expect(error!.message, String(baseUrl)).toBe('PFR endpoint is missing baseUrl or apiKey');
    }
  });

  it('sends buyerId only when it is not empty', async () => {
    const bodyFor = async (buyerId: string | undefined) => {
      let sent = '';
      const fetchFn = (async (_url: string, init: RequestInit) => {
        sent = init.body as string;
        return new Response(JSON.stringify({ invoiceNumber: 'X' }), { status: 200 });
      }) as unknown as typeof fetch;
      await new PfrHttpProvider({ fetchFn }).issueInvoice(realEndpoint, { ...sampleRequest, buyerId });
      return JSON.parse(sent).invoiceRequest as Record<string, unknown>;
    };
    expect('buyerId' in (await bodyFor(''))).toBe(false);
    expect('buyerId' in (await bodyFor(undefined))).toBe(false);
    const withBuyer = await bodyFor('RS123');
    expect(withBuyer.buyerId).toBe('RS123');
    // Position on the wire: after the referent fields and before payment.
    expect(Object.keys(withBuyer)).toEqual([
      'invoiceType',
      'transactionType',
      'buyerId',
      'payment',
      'items',
    ]);
  });

  it('never returns the journal', async () => {
    const c = responseCases.find((r) => r.name === 'ok-with-journal-dropped')!;
    expect(c.body).toContain('journal');
    const { result } = await outcome(new PfrHttpProvider({ fetchFn: respondWith(c) }));
    expect(Object.keys(result!).sort()).toEqual([
      'invoiceImageBase64',
      'invoiceNumber',
      'qrCodeBase64',
      'sdcDateTime',
      'signature',
      'taxItems',
      'totalAmount',
      'verificationUrl',
    ]);
  });

  it('reads no environment variable', () => {
    const dir = resolve(fileURLToPath(new URL('../', import.meta.url)));
    const files = (readdirSync(dir, { recursive: true }) as string[])
      .map((f) => f.replaceAll('\\', '/'))
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThanOrEqual(10);
    expect(files).toContain('pfr/http-provider.ts');
    // The tests may read FISCAL_POS_ROOT; the shipped sources may not read anything.
    const reads = /\bprocess\s*(?:\.|\[)\s*['"`]?env|\{\s*env\s*\}\s*=\s*process/;
    const offenders = files.filter((f) => reads.test(readFileSync(resolve(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
