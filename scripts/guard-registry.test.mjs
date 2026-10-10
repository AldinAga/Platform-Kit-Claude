import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { registryProblem } from './registry-check.mjs';

const script = fileURLToPath(new URL('./guard-registry.mjs', import.meta.url));

// Runs the guard the way prepublishOnly does, with only the registry variable
// controlled, so the exit code is what a real publish would see.
function run(registry) {
  const env = { ...process.env };
  delete env.npm_config_registry;
  if (registry !== undefined) env.npm_config_registry = registry;
  return spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
}

test('refuses the public npm registry', () => {
  for (const r of [
    'https://registry.npmjs.org/',
    'https://registry.npmjs.org',
    'http://registry.npmjs.org/',
    'https://REGISTRY.NPMJS.ORG/',
    'https://registry.yarnpkg.com/',
  ]) {
    const p = run(r);
    assert.equal(p.status, 1, r);
    assert.match(p.stderr, /refusing to publish/, r);
  }
});

test('refuses when no registry is set', () => {
  const p = run(undefined);
  assert.equal(p.status, 1);
  assert.match(p.stderr, /--registry/);
  assert.notEqual(registryProblem(''), null);
});

test('refuses an unparsable registry', () => {
  assert.notEqual(registryProblem('not a url'), null);
});

test('allows the local and NAS registries', () => {
  for (const r of ['http://localhost:4873', 'http://localhost:4873/', 'http://192.168.1.20:4873/']) {
    const p = run(r);
    assert.equal(p.status, 0, `${r}: ${p.stderr}`);
  }
});

// A guard that only runs when import.meta.url equals argv[1] does nothing when the
// scripts folder is reached through a junction or symlink (ESM resolves the real
// path, argv[1] is not resolved), and then exits 0: a publish guard failing open.
// Reaching it through a junction must still refuse.
describe('through a junction to the scripts folder', () => {
  let dir;
  let viaJunction;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'guard-junction-'));
    const link = join(dir, 'linked-scripts');
    symlinkSync(dirname(script), link, 'junction');
    viaJunction = join(link, 'guard-registry.mjs');
  });
  after(() => {
    // rmSync on a junction removes the link, not the target's contents.
    rmSync(dir, { recursive: true, force: true });
  });

  const runVia = (registry) => {
    const env = { ...process.env, npm_config_registry: registry };
    return spawnSync(process.execPath, [viaJunction], { env, encoding: 'utf8' });
  };

  test('still refuses the public npm registry', () => {
    const p = runVia('https://registry.npmjs.org/');
    assert.equal(p.status, 1, p.stdout + p.stderr);
    assert.match(p.stderr, /refusing to publish/);
  });

  test('still allows localhost', () => {
    const p = runVia('http://localhost:4873/');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /publishing to/);
  });
});
