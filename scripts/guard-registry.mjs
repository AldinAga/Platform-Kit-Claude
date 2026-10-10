// Runs from each package's prepublishOnly. The @platform scope is not ours on
// npmjs, and these packages hold the licensing contract (and its test keys), so a
// publish that lands on the public registry would leak the code and could not be
// fully taken back. Publishing is allowed only to an explicitly named registry
// that is not a public npm host.
//
// It reads npm_config_registry, which pnpm and npm set from --registry. When it is
// unset we refuse rather than guess: the fallback would be the public registry.
// There is deliberately no publishConfig.registry in the packages, because it
// would pin one host and break publishing to the NAS.
import { fileURLToPath } from 'node:url';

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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const problem = registryProblem(process.env.npm_config_registry);
  if (problem) {
    console.error(`guard-registry: refusing to publish: ${problem}`);
    process.exit(1);
  }
  console.log(`guard-registry: publishing to ${process.env.npm_config_registry}`);
}
