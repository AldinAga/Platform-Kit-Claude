import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The entries a browser bundle may import. Everything they reach, transitively, must avoid Node
// builtins, whether spelled `node:crypto` or the bare `crypto` that bundlers also choke on.
const BROWSER_ENTRIES = ['src/index.ts'];

// The floor: files the walk from the root entry must reach. An empty or truncated walk fails here
// instead of passing "no violations" on nothing.
const REACHED_NOW = ['src/index.ts', 'src/types.ts', 'src/errors.ts'];
// Task 3's modules (amounts, issue-payload, request, rules, retry, request-id) are enforced by the
// equality test below; the plan's reach list names them as well.

const SPECIFIER = [
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g, // import x from '...', export * from '...'
  /\bimport\s*['"]([^'"]+)['"]/g, // import '...'
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, // import('...')
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g, // require('...')
];

const builtins = new Set(builtinModules.flatMap((m) => [m, m.split('/')[0]]));

function isNodeBuiltin(spec: string): boolean {
  return spec.startsWith('node:') || builtins.has(spec) || builtins.has(spec.split('/')[0]);
}

/** Walks relative imports from the entries; returns the files reached and every builtin import. */
export function scan(entries: string[], read: (file: string) => string | undefined) {
  const seen = new Set<string>();
  const violations: string[] = [];
  const queue = [...entries];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const src = read(file);
    if (src === undefined) {
      violations.push(`${file}: cannot read`);
      continue;
    }
    for (const re of SPECIFIER) {
      for (const m of src.matchAll(re)) {
        const spec = m[1];
        if (spec.startsWith('.')) {
          queue.push(resolve(dirname(file), spec).replace(/\.js$/, '.ts'));
        } else if (isNodeBuiltin(spec)) {
          violations.push(`${file}: imports ${spec}`);
        }
      }
    }
  }
  return { seen, violations };
}

const root = process.cwd();
const fromDisk = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);
const rel = (f: string) => relative(root, f).replaceAll('\\', '/');

describe('browser-safe entries reach no Node builtin', () => {
  const result = scan(
    BROWSER_ENTRIES.map((e) => resolve(root, e)),
    fromDisk,
  );

  it('walks every browser-safe module', () => {
    const files = [...result.seen].map(rel).sort();
    expect(files).toEqual(expect.arrayContaining(REACHED_NOW));
    // The root entry must not pull in the PFR provider (it holds the API key) or the Node-only mock.
    expect(files.filter((f) => f.startsWith('src/pfr/') || f.startsWith('src/mock/'))).toEqual([]);
  });

  it('reaches exactly the browser-safe modules on disk', () => {
    // Every non-test .ts file outside pfr/ and mock/ must be reachable from the root entry, so a
    // module that index.ts forgets to export (or a stray file) fails here instead of going unscanned.
    const onDisk = (readdirSync(resolve(root, 'src'), { recursive: true }) as string[])
      .map((f) => `src/${f.replaceAll('\\', '/')}`)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => !f.startsWith('src/pfr/') && !f.startsWith('src/mock/'))
      .sort();
    expect(onDisk.length).toBeGreaterThanOrEqual(REACHED_NOW.length);
    expect([...result.seen].map(rel).sort()).toEqual(onDisk);
  });

  it('finds no node: or bare builtin import', () => {
    expect(result.violations.map((v) => v.replace(root, '').replaceAll('\\', '/'))).toEqual([]);
  });
});

describe('the scanner itself', () => {
  const fake = (files: Record<string, string>) => (f: string) => files[rel(f)];

  it('flags node: and bare builtins, also through a relative import', () => {
    const { violations } = scan([resolve(root, 'a.ts')], fake({
      'a.ts': "export * from './b.js';\nimport type { X } from './c.js';",
      'b.ts': "import { createHash } from 'crypto';",
      'c.ts': "import assert from 'node:assert/strict';\nconst fs = require('fs/promises');",
    }));
    expect(violations.map((v) => v.split(': ')[1]).sort()).toEqual([
      'imports crypto',
      'imports fs/promises',
      'imports node:assert/strict',
    ]);
  });

  it('flags multi-line imports and dynamic imports', () => {
    const { violations } = scan([resolve(root, 'a.ts')], fake({
      'a.ts': "import {\n  readFileSync,\n} from 'fs';\nconst p = import('path');",
    }));
    expect(violations).toHaveLength(2);
  });

  it('ignores relative modules and non-builtin packages', () => {
    const { violations } = scan([resolve(root, 'a.ts')], fake({
      'a.ts': "import { x } from './b.js';\nimport y from 'some-package';",
      'b.ts': 'export const x = 1;',
    }));
    expect(violations).toEqual([]);
  });
});
