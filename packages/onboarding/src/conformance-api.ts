// Pure types, no imports: shared by both conformance entries so one adapter fits both suites.

export type ConformanceTestFn = () => Promise<void> | void;

/**
 * The slice of a test runner the conformance suites need. Jest's and Vitest's `describe`/`it`
 * satisfy it as they are. `skip` is optional: a runner without it still gets a registered
 * (passing, clearly named) case for an opted-out check, so the opt-out stays visible.
 */
export interface ConformanceTestApi {
  describe(name: string, fn: () => void): void;
  it: ((name: string, fn: ConformanceTestFn) => void) & {
    skip?: (name: string, fn: ConformanceTestFn) => void;
  };
}
