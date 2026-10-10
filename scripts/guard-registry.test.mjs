import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { registryProblem } from './guard-registry.mjs';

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
