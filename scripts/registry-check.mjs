// The pure decision behind guard-registry.mjs, kept apart so the tests can import
// it without running the guard. The guard itself must stay a bare top-level script:
// an entry-point check here (comparing import.meta.url to argv[1]) is what once let
// a publish through when the scripts folder was reached via a junction.

// The public registry and its common mirror of it.
const PUBLIC_HOSTS = ['npmjs.org', 'npmjs.com', 'yarnpkg.com'];

/** A human-readable reason to refuse, or null when the registry is allowed. */
export function registryProblem(value) {
  if (!value) {
    return 'no registry is set; publish with --registry http://localhost:4873 (or the NAS address)';
  }
  let host;
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    return `registry "${value}" is not a URL`;
  }
  if (PUBLIC_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    return `registry "${value}" is the public npm registry; @platform packages are private`;
  }
  return null;
}
