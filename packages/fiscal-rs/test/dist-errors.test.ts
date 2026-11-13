import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// The build goes to a private directory, never to dist/: a test run cannot race with, or leave
// behind, a `pnpm build`, and no other test reads dist/.
const pkgRoot = fileURLToPath(new URL('..', import.meta.url));
let outDir = '';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cjs = any;
const load = (file: string): Cjs => createRequire(join(outDir, 'x.cjs'))(join(outDir, file));

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), 'fiscal-rs-dist-'));
  const tsupCli = resolve(pkgRoot, 'node_modules/tsup/dist/cli-default.js');
  execFileSync(process.execPath, [tsupCli, '--out-dir', outDir, '--no-dts'], {
    cwd: pkgRoot,
    stdio: 'pipe',
  });
}, 120_000);

afterAll(() => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

describe('the built CommonJS entries', () => {
  it('an error thrown by the CJS pfr entry passes the root guard', async () => {
    const root = load('index.cjs');
    const pfr = load('pfr/index.cjs');
    let thrown: unknown;
    try {
      await new pfr.PfrHttpProvider().issueInvoice(
        { baseUrl: null, apiKey: undefined },
        { requestId: 'a'.repeat(32), invoiceType: 'Normal', transactionType: 'Sale', items: [], payment: [] },
      );
    } catch (e) {
      thrown = e;
    }
    expect(thrown, 'the pfr entry threw').toBeInstanceOf(Error);
    expect((thrown as { errorCode?: string }).errorCode).toBe('PROFILE_INCOMPLETE');
    expect(root.isFiscalProviderError(thrown)).toBe(true);
  });

  it('states whether instanceof holds across CJS entries', () => {
    // tsup inlines errors.ts into each CJS entry, so the entries hold different classes and
    // instanceof is false across them. That is why callers must use isFiscalProviderError.
    const root = load('index.cjs');
    const pfr = load('pfr/index.cjs');
    const fromPfr = new pfr.PfrHttpProvider().issueInvoice(
      { baseUrl: null, apiKey: undefined },
      { requestId: 'a'.repeat(32), invoiceType: 'Normal', transactionType: 'Sale', items: [], payment: [] },
    );
    return fromPfr.then(
      () => expect.unreachable('expected a rejection'),
      (err: unknown) => {
        expect(err instanceof root.FiscalProviderError).toBe(false);
        expect(root.isFiscalProviderError(err)).toBe(true);
      },
    );
  });
});
