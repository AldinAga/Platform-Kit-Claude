import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type Cond = { types: string; default: string };
const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
  types: string;
  main: string;
  sideEffects: unknown;
  exports: Record<string, { import: Cond; require: Cond }>;
  typesVersions: Record<string, Record<string, string[]>>;
};
const tsup = readFileSync(resolve(process.cwd(), 'tsup.config.ts'), 'utf8');

describe('package entry points', () => {
  const subpaths = Object.keys(pkg.exports).filter((k) => k !== '.');

  it('maps every subpath in typesVersions to its CommonJS declarations', () => {
    // TypeScript's node10 resolution (a CommonJS consumer without moduleResolution) ignores
    // `exports`; typesVersions is the only way it finds a subpath's types.
    const map = pkg.typesVersions['*'];
    expect(Object.keys(map).sort()).toEqual(subpaths.map((s) => s.slice(2)).sort());
    for (const s of subpaths) expect(map[s.slice(2)]).toEqual([pkg.exports[s].require.types]);
  });

  it('has no "*" fallback in typesVersions', () => {
    // A "*" pattern also rewrites the root `types` path (dist/index.d.cts -> dist/dist/...), which
    // breaks the root import under node10; checked with tsc 5.9.
    expect(Object.keys(pkg.typesVersions['*'])).not.toContain('*');
  });

  it('points the legacy root fields at the CommonJS build', () => {
    expect(pkg.main).toBe(pkg.exports['.'].require.default.replace('./', ''));
    expect(pkg.types).toBe(pkg.exports['.'].require.types.replace('./', ''));
  });

  it('builds every exported entry', () => {
    for (const s of subpaths) {
      const entry = pkg.exports[s].import.default.replace('./dist/', '').replace(/\.js$/, '');
      expect(tsup, `tsup entry for ${s}`).toContain(`'${entry}':`);
    }
  });

  it('declares itself free of side effects', () => {
    expect(pkg.sideEffects).toBe(false);
  });
});
