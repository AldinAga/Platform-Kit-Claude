// Fails when a vendored platform-* tarball differs from the one the kit released.
// No install needed (Node 20+). From a consumer repo:
//   curl -fsSL https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/master/tools/check-vendored-licensing.mjs | node --input-type=module - vendor/platform/platform-licensing-0.5.2.tgz
// (the same for vendor/platform/platform-money-<x.y.z>.tgz). The version comes from the file name; the expected sha512 from releases.json in the kit
// (fetched from master, from `--ref <commit SHA or tag>` so the check does not depend on a moving branch,
// or `--releases <path>` for a local copy). Exit 0 match, 1 mismatch,
// 2 usage error or version not in releases.json (an unknown version is never a pass).
// @author Ald1n <https://ald1n.com>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const raw = (ref) => `https://raw.githubusercontent.com/AldinAga/Platform-Kit-Claude/${ref}/releases.json`;
const REF = /^[0-9A-Za-z][0-9A-Za-z._-]{0,99}$/;

function expectedFor(releases, file) {
  const m = /^platform-(licensing|money|fiscal-rs|onboarding|legal-ids-rs|format-rs)-(\d+\.\d+\.\d+)\.tgz$/.exec(basename(file));
  if (!m) return { error: `${file}: expected a file named platform-<licensing|money|fiscal-rs|onboarding|legal-ids-rs|format-rs>-<x.y.z>.tgz` };
  const name = `platform-${m[1]}`;
  const expected = releases?.[name]?.[m[2]];
  if (typeof expected !== 'string') return { error: `${name} ${m[2]} is not in releases.json` };
  return { name, version: m[2], expected };
}

async function main(argv) {
  const i = argv.indexOf('--releases');
  const local = i >= 0 ? argv.splice(i, 2)[1] : null;
  const ri = argv.indexOf('--ref');
  const ref = ri >= 0 ? argv.splice(ri, 2)[1] : 'master';
  if (!REF.test(ref ?? '')) {
    console.error('--ref must be a commit SHA, tag or branch name');
    return 2;
  }
  const [file] = argv;
  if (!file) {
    console.error('usage: node check-vendored-licensing.mjs [--ref <sha>] [--releases <releases.json>] <platform-NAME-x.y.z.tgz>');
    return 2;
  }
  let releases;
  try {
    releases = JSON.parse(local ? readFileSync(local, 'utf8') : await (await fetch(raw(ref))).text());
  } catch (e) {
    console.error(`cannot read releases.json: ${e.message}`);
    return 2;
  }
  const r = expectedFor(releases, file);
  if (r.error) {
    console.error(r.error);
    // The tag is cut before the hash exists (docs/releasing.md steps 4-7): its releases.json never lists its own version.
    if (r.error.endsWith('is not in releases.json')) {
      console.error(`  checked ref: ${local ? `local file ${local}` : ref}. A release tag cannot list its own version; use --ref <the commit that added it> (the releases PR merge commit, or master).`);
    }
    return 2;
  }
  const actual = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
  if (actual !== r.expected) {
    console.error(`MISMATCH ${r.name} ${r.version}\n  vendored: ${actual}\n  released: ${r.expected}`);
    return 1;
  }
  console.log(`ok ${r.name} ${r.version} matches the released tarball`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
