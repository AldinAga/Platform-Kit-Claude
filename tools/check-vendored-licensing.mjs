// Fails when a vendored platform-licensing tarball differs from the one the kit released.
// No install needed (Node 20+). From a consumer repo:
//   curl -fsSL https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/master/tools/check-vendored-licensing.mjs | node --input-type=module - vendor/platform/platform-licensing-0.5.2.tgz
// The version comes from the file name; the expected sha512 from releases.json in the kit
// (fetched from master, or --releases <path> for a local copy). Exit 0 match, 1 mismatch,
// 2 usage error or version not in releases.json (an unknown version is never a pass).
// @author Ald1n <https://ald1n.com>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const RAW = 'https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/master/releases.json';

function expectedFor(releases, file) {
  const m = /^platform-licensing-(\d+\.\d+\.\d+)\.tgz$/.exec(basename(file));
  if (!m) return { error: `${file}: expected a file named platform-licensing-<x.y.z>.tgz` };
  const expected = releases?.['platform-licensing']?.[m[1]];
  if (typeof expected !== 'string') return { error: `version ${m[1]} is not in releases.json` };
  return { version: m[1], expected };
}

async function main(argv) {
  const i = argv.indexOf('--releases');
  const local = i >= 0 ? argv.splice(i, 2)[1] : null;
  const [file] = argv;
  if (!file) {
    console.error('usage: node check-vendored-licensing.mjs [--releases <releases.json>] <platform-licensing-x.y.z.tgz>');
    return 2;
  }
  let releases;
  try {
    releases = JSON.parse(local ? readFileSync(local, 'utf8') : await (await fetch(RAW)).text());
  } catch (e) {
    console.error(`cannot read releases.json: ${e.message}`);
    return 2;
  }
  const r = expectedFor(releases, file);
  if (r.error) {
    console.error(r.error);
    return 2;
  }
  const actual = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
  if (actual !== r.expected) {
    console.error(`MISMATCH platform-licensing ${r.version}\n  vendored: ${actual}\n  released: ${r.expected}`);
    return 1;
  }
  console.log(`ok platform-licensing ${r.version} matches the released tarball`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
