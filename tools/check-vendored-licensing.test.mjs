import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-vendored-licensing.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'cvl-'));
const bytes = Buffer.from('tarball bytes');
// sha512 of "tarball bytes", computed by the test itself so the table is not derived from the subject.
const { createHash } = await import('node:crypto');
const hash = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const releases = join(dir, 'releases.json');
writeFileSync(releases, JSON.stringify({ 'platform-licensing': { '1.2.3': hash }, 'platform-money': { '4.5.6': hash }, 'platform-fiscal-rs': { '7.8.9': hash }, 'platform-onboarding': { '7.8.9': hash }, 'platform-legal-ids-rs': { '7.8.9': hash }, 'platform-format-rs': { '7.8.9': hash } }));
const run = (name, content) => {
  const f = join(dir, name);
  writeFileSync(f, content);
  return spawnSync(process.execPath, [script, '--releases', releases, f], { encoding: 'utf8' });
};

test('same bytes: exit 0', () => assert.equal(run('platform-licensing-1.2.3.tgz', bytes).status, 0));
test('one byte differs: exit 1', () => assert.equal(run('platform-licensing-1.2.3.tgz', Buffer.from('tarball byteS')).status, 1));
test('version missing from the table: exit 2, never a pass', () => assert.equal(run('platform-licensing-9.9.9.tgz', bytes).status, 2));
test('a missing version names the ref to use instead of a release tag', () => {
  const f = join(dir, 'platform-licensing-9.9.9.tgz');
  writeFileSync(f, bytes);
  const r = spawnSync(process.execPath, [script, '--ref', 'licensing-v9.9.9', '--releases', releases, f], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not in releases\.json/);
  assert.match(r.stderr, /release tag cannot list its own version/);
});
test('wrong file name: exit 2', () => assert.equal(run('other-1.2.3.tgz', bytes).status, 2));
test('a malformed --ref is refused before any request: exit 2', () => {
  const f = join(dir, 'platform-licensing-1.2.3.tgz');
  writeFileSync(f, bytes);
  for (const ref of ['a b', '../x', '', 'x;y', '-rf']) {
    assert.equal(spawnSync(process.execPath, [script, '--ref', ref, f], { encoding: 'utf8' }).status, 2, ref);
  }
});
test('--ref with --releases still reads the local table', () => {
  const f = join(dir, 'platform-licensing-1.2.3.tgz');
  writeFileSync(f, bytes);
  assert.equal(spawnSync(process.execPath, [script, '--ref', 'abc123', '--releases', releases, f], { encoding: 'utf8' }).status, 0);
});
test('platform-money is checked against its own table entry', () => {
  assert.equal(run('platform-money-4.5.6.tgz', bytes).status, 0);
  assert.equal(run('platform-money-4.5.6.tgz', Buffer.from('other')).status, 1);
  // a version that exists only for the other package is unknown, never a pass
  assert.equal(run('platform-money-1.2.3.tgz', bytes).status, 2);
  assert.equal(run('platform-licensing-4.5.6.tgz', bytes).status, 2);
});
test('fiscal-rs and onboarding tarballs are checked too', () => {
  assert.equal(run('platform-fiscal-rs-7.8.9.tgz', bytes).status, 0);
  assert.equal(run('platform-onboarding-7.8.9.tgz', bytes).status, 0);
  assert.equal(run('platform-onboarding-7.8.9.tgz', Buffer.from('x')).status, 1);
  assert.equal(run('platform-fiscal-rs-1.2.3.tgz', bytes).status, 2);
});
test('legal-ids-rs tarballs are checked too (an unknown package name is still exit 2)', () => {
  assert.equal(run('platform-legal-ids-rs-7.8.9.tgz', bytes).status, 0);
  assert.equal(run('platform-legal-ids-rs-7.8.9.tgz', Buffer.from('x')).status, 1);
  assert.equal(run('platform-legal-ids-rs-1.0.0.tgz', bytes).status, 2);
  assert.equal(run('platform-legal-ids-7.8.9.tgz', bytes).status, 2);
});

test('format-rs tarballs are checked too', () => {
  assert.equal(run('platform-format-rs-7.8.9.tgz', bytes).status, 0);
  assert.equal(run('platform-format-rs-7.8.9.tgz', Buffer.from('x')).status, 1);
  assert.equal(run('platform-format-rs-1.0.0.tgz', bytes).status, 2);
});

