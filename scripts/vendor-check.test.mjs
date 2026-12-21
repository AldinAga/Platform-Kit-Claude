import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare } from './vendor-check.mjs';

const packs = new Map([['platform-licensing-0.4.0.tgz', 'A']]);

test('same hash: no findings', () => {
  assert.deepEqual(compare(packs, new Map([['platform-licensing-0.4.0.tgz', 'A']])), []);
});
test('same name, other bytes: mismatch', () => {
  assert.equal(compare(packs, new Map([['platform-licensing-0.4.0.tgz', 'B']]))[0].kind, 'mismatch');
});
test('older version: behind', () => {
  assert.equal(compare(packs, new Map([['platform-licensing-0.3.0.tgz', 'X']]))[0].kind, 'behind');
});
test('package the kit does not pack: unknown; non-platform files ignored', () => {
  const f = compare(packs, new Map([['platform-zzz-1.0.0.tgz', 'X'], ['other.tgz', 'Y']]));
  assert.deepEqual(f.map((x) => x.kind), ['unknown']);
});
