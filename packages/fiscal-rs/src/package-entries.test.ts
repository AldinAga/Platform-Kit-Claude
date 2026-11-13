import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type Cond = { types: string; default: string };
const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
  types: string;
  main: string;
  sideEffects: unknown;
  type: string;
  dependencies?: Record<string, string>;
  engines: { node: string };
  exports: Record<string, { import: Cond; require: Cond } | string>;
  typesVersions: Record<string, Record<string, string[]>>;
};
const tsup = readFileSync(resolve(process.cwd(), 'tsup.config.ts'), 'utf8');

// A subpath is a built entry unless it points straight at a shipped file (the vectors).
const isFile = (k: string) => k.startsWith('./vectors/');
const entryOf = (k: string) => pkg.exports[k] as { import: Cond; require: Cond };

describe('package entry points', () => {
  const subpaths = Object.keys(pkg.exports).filter((k) => k !== '.' && !isFile(k));

  it('maps every subpath in typesVersions to its CommonJS declarations', () => {
    // TypeScript's node10 resolution (a CommonJS consumer without moduleResolution) ignores
    // `exports`; typesVersions is the only way it finds a subpath's types.
    const map = pkg.typesVersions['*'];
    expect(Object.keys(map).sort()).toEqual(subpaths.map((s) => s.slice(2)).sort());
    for (const s of subpaths) expect(map[s.slice(2)]).toEqual([entryOf(s).require.types]);
  });

  it('has no "*" fallback in typesVersions', () => {
    // A "*" pattern also rewrites the root `types` path (dist/index.d.cts -> dist/dist/...), which
    // breaks the root import under node10; checked with tsc 5.9.
    expect(Object.keys(pkg.typesVersions['*'])).not.toContain('*');
  });

  it('points the legacy root fields at the CommonJS build', () => {
    expect(pkg.main).toBe(entryOf('.').require.default.replace('./', ''));
    expect(pkg.types).toBe(entryOf('.').require.types.replace('./', ''));
  });

  it('builds every exported entry', () => {
    // The floor: ./pfr and ./mock must be among the entries, or the loop below could pass on none.
    expect(subpaths.sort()).toEqual(['./mock', './pfr']);
    for (const s of ['.', ...subpaths]) {
      const entry = entryOf(s).import.default.replace('./dist/', '').replace(/\.js$/, '');
      // A key without a slash (`index`) is written bare, the others quoted.
      const key = entry.includes('/') ? `'${entry}':` : `${entry}:`;
      expect(tsup, `tsup entry for ${s}`).toContain(key);
    }
  });

  it('exports the vectors file', () => {
    const key = './vectors/pfr-v1.json';
    expect(pkg.exports[key]).toBe('./vectors/pfr-v1.json');
    expect(existsSync(resolve(process.cwd(), pkg.exports[key] as string))).toBe(true);
  });

  it('ships no runtime dependencies and targets ES modules on Node 20', () => {
    // The scanner flags builtins only; this is what keeps a third-party import out of the package.
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(pkg.type).toBe('module');
    expect(pkg.engines.node).toBe('>=20');
  });

  it('declares itself free of side effects', () => {
    expect(pkg.sideEffects).toBe(false);
  });
});
