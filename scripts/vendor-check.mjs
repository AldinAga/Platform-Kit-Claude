// Reports when a consumer's vendor/ tarballs differ from what this kit packs.
// Usage: node scripts/vendor-check.mjs <vendor-dir> [<vendor-dir> ...]
// Run `pnpm build` first (pnpm pack needs dist). Exit 1 on any mismatch or missing pack.
// A tarball for an older version than the kit's current one is reported as "behind", not
// as a mismatch: a consumer may pin an old version on purpose, but it must know it does.
// @author Ald1n <https://ald1n.com>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sha512 = (buf) => 'sha512-' + createHash('sha512').update(buf).digest('base64');

/** packs: Map<filename, sha512>; vendor: Map<filename, sha512> -> list of findings. */
export function compare(packs, vendor) {
  const findings = [];
  for (const [file, hash] of vendor) {
    const m = /^platform-(.+)-(\d+\.\d+\.\d+)\.tgz$/.exec(file);
    if (!m) continue;
    if (packs.has(file)) {
      if (packs.get(file) !== hash) findings.push({ file, kind: 'mismatch', want: packs.get(file), got: hash });
    } else {
      const current = [...packs.keys()].find((p) => p.startsWith(`platform-${m[1]}-`));
      findings.push({ file, kind: current ? 'behind' : 'unknown', current });
    }
  }
  return findings;
}

function packAll(root) {
  const out = mkdtempSync(join(tmpdir(), 'kit-pack-'));
  const packs = new Map();
  for (const name of readdirSync(join(root, 'packages'))) {
    const dir = join(root, 'packages', name);
    if (!existsSync(join(dir, 'package.json'))) continue;
    execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: dir, shell: true, stdio: 'pipe' });
  }
  for (const f of readdirSync(out)) packs.set(f, sha512(readFileSync(join(out, f))));
  return packs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error('usage: node scripts/vendor-check.mjs <vendor-dir> [...]');
    process.exit(2);
  }
  const packs = packAll(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  let bad = false;
  for (const dir of dirs) {
    const vendor = new Map(
      readdirSync(dir).filter((f) => f.endsWith('.tgz')).map((f) => [f, sha512(readFileSync(join(dir, f)))])
    );
    for (const f of compare(packs, vendor)) {
      const fail = f.kind !== 'behind';
      bad ||= fail;
      console.log(`${fail ? 'FAIL' : 'WARN'} ${dir}: ${f.file} ${f.kind}${f.current ? ` (kit has ${f.current})` : ''}`);
    }
  }
  console.log(bad ? 'vendor drift found' : 'vendor tarballs match the kit');
  process.exit(bad ? 1 : 0);
}
