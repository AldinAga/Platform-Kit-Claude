// Reports when a consumer's vendor/ tarballs differ from what this kit packs.
// Usage: node scripts/vendor-check.mjs <vendor-dir> [<vendor-dir> ...]
// Run `pnpm build` first (pnpm pack needs dist). Exit 1 on a content mismatch.
// Content = every file in the tarball except package/package.json. Same bytes = ok.
// Same content but different package.json (e.g. scripts) = INFO. Different content = FAIL.
// A tarball for an older version than the kit's current one is a WARN: a consumer may pin
// an old version on purpose, but it must know it does.
// @author Ald1n <https://ald1n.com>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sha512 = (buf) => 'sha512-' + createHash('sha512').update(buf).digest('base64');

/** Reads a .tgz into { hash, files: Map<path, sha512> }; package/package.json is left out of files. */
export function readTgz(buf) {
  const tar = gunzipSync(buf);
  const files = new Map();
  for (let off = 0; off + 512 <= tar.length; ) {
    const name = tar.toString('utf8', off, off + 100).replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(tar.toString('utf8', off + 124, off + 136).replace(/\0.*$/s, '').trim() || '0', 8);
    const type = String.fromCharCode(tar[off + 156]);
    off += 512;
    if ((type === '0' || type === '\0') && name !== 'package/package.json') {
      files.set(name, sha512(tar.subarray(off, off + size)));
    }
    off += Math.ceil(size / 512) * 512;
  }
  return { hash: sha512(buf), files };
}

// README.md is documentation, not code: a tarball made before the package had one (or after it
// changed) is the same code. Treated like package.json: INFO, not FAIL.
const withoutDocs = (m) => new Map([...m].filter(([k]) => k !== 'package/README.md'));
const sameFiles = (a, b) => {
  const [x, y] = [withoutDocs(a), withoutDocs(b)];
  return x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);
};

/** packs, vendor: Map<filename, {hash, files}> -> findings of kind mismatch | info | behind | unknown. */
export function compare(packs, vendor) {
  const findings = [];
  for (const [file, v] of vendor) {
    const m = /^platform-(.+)-(\d+\.\d+\.\d+)\.tgz$/.exec(file);
    if (!m) continue;
    const p = packs.get(file);
    if (p) {
      if (p.hash === v.hash) continue;
      findings.push({ file, kind: sameFiles(p.files, v.files) ? 'info' : 'mismatch' });
    } else {
      const current = [...packs.keys()].find((k) => k.startsWith(`platform-${m[1]}-`));
      findings.push({ file, kind: current ? 'behind' : 'unknown', current });
    }
  }
  return findings;
}

function packAll(root) {
  const out = mkdtempSync(join(tmpdir(), 'kit-pack-'));
  for (const name of readdirSync(join(root, 'packages'))) {
    const dir = join(root, 'packages', name);
    if (!existsSync(join(dir, 'package.json'))) continue;
    execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: dir, shell: true, stdio: 'pipe' });
  }
  return readDir(out);
}

const readDir = (dir) =>
  new Map(readdirSync(dir).filter((f) => f.endsWith('.tgz')).map((f) => [f, readTgz(readFileSync(join(dir, f)))]));

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error('usage: node scripts/vendor-check.mjs <vendor-dir> [...]');
    process.exit(2);
  }
  const packs = packAll(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  const label = { mismatch: 'FAIL', info: 'INFO', behind: 'WARN', unknown: 'WARN' };
  const note = { info: 'same content, package.json or README differs', behind: 'older than the kit', mismatch: 'content differs' };
  let bad = false;
  for (const dir of dirs) {
    for (const f of compare(packs, readDir(dir))) {
      bad ||= f.kind === 'mismatch';
      console.log(`${label[f.kind]} ${dir}: ${f.file} ${note[f.kind] ?? f.kind}${f.current ? ` (kit has ${f.current})` : ''}`);
    }
  }
  console.log(bad ? 'vendor content drift found' : 'vendor content matches the kit');
  process.exit(bad ? 1 : 0);
}
