import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { compare, readTgz } from './vendor-check.mjs';

// Minimal ustar writer: entries are [name, content].
function tgz(entries) {
  const blocks = [];
  for (const [name, text] of entries) {
    const body = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write(body.length.toString(8).padStart(11, '0'), 124);
    h.write('0', 156);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
const pk = (...e) => new Map([['platform-money-0.2.1.tgz', readTgz(tgz(e))]]);
const dist = ['package/dist/index.js', 'code'];

test('identical tarball: no findings', () => {
  assert.deepEqual(compare(pk(dist, ['package/package.json', '{}']), pk(dist, ['package/package.json', '{}'])), []);
});
test('only package.json differs: info', () => {
  const f = compare(pk(dist, ['package/package.json', '{}']), pk(dist, ['package/package.json', '{"scripts":{}}']));
  assert.deepEqual(f.map((x) => x.kind), ['info']);
});
test('README only in the kit tarball (or different): info, not mismatch', () => {
  const f = compare(pk(dist, ['package/README.md', '# new'], ['package/package.json', '{}']), pk(dist, ['package/package.json', '{}']));
  assert.deepEqual(f.map((x) => x.kind), ['info']);
  const g = compare(pk(dist, ['package/README.md', '# a']), pk(dist, ['package/README.md', '# b']));
  assert.deepEqual(g.map((x) => x.kind), ['info']);
});
test('a README does not hide a code difference', () => {
  const f = compare(pk(dist, ['package/README.md', '# new']), pk(['package/dist/index.js', 'other']));
  assert.deepEqual(f.map((x) => x.kind), ['mismatch']);
});
test('dist differs: mismatch', () => {
  const f = compare(pk(dist, ['package/package.json', '{}']), pk(['package/dist/index.js', 'other'], ['package/package.json', '{}']));
  assert.deepEqual(f.map((x) => x.kind), ['mismatch']);
});
test('older version: behind; unknown package: unknown; non-platform file ignored', () => {
  const t = readTgz(tgz([dist]));
  const f = compare(pk(dist), new Map([['platform-money-0.1.0.tgz', t], ['platform-zzz-1.0.0.tgz', t], ['x.tgz', t]]));
  assert.deepEqual(f.map((x) => x.kind), ['behind', 'unknown']);
});
