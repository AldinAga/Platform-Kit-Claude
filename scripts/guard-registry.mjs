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
//
// The check runs unconditionally at top level. An earlier "only when run directly"
// test (import.meta.url vs argv[1]) silently did nothing, and exited 0, when the
// path went through a junction or symlink: a guard must fail closed, not open.
// The decision lives in registry-check.mjs so tests can import it without running this.
import { registryProblem } from './registry-check.mjs';

const problem = registryProblem(process.env.npm_config_registry);
if (problem) {
  console.error(`guard-registry: refusing to publish: ${problem}`);
  process.exit(1);
}
console.log(`guard-registry: publishing to ${process.env.npm_config_registry}`);
