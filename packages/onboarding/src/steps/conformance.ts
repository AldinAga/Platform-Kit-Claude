import assert from 'node:assert/strict';
import type { FirstRunPlan } from './index.js';
import type { ConformanceTestApi } from '../conformance-api.js';

export type { ConformanceTestApi, ConformanceTestFn } from '../conformance-api.js';

export interface StepConformanceOptions<Ctx, S> {
  /** A fresh, isolated context per step, so one step's data cannot mask another's duplicate. */
  makeCtx: () => Promise<Ctx>;
  /** Input per step key. It must make the step succeed; a refusal fails that step's case. */
  inputs: Record<string, unknown>;
  /** Snapshot of everything the product considers observable (rows, settings, files...). */
  observe: (ctx: Ctx) => Promise<S>;
  /** Throws when two snapshots differ. The product decides what counts as noise. Default: deepStrictEqual. */
  equal?: (a: S, b: S) => void;
}

type TestApi = ConformanceTestApi;

/**
 * Registers one test per step: run it twice on a fresh context and require the same observable
 * state, a `done` result both times, and `isDone` true afterwards. It asserts with node:assert
 * and takes `describe`/`it` from the caller (default: the runner's globals), so it runs
 * unchanged under Jest and Vitest and imports neither.
 */
export function runStepConformance<Ctx, S>(
  plan: FirstRunPlan<Ctx>,
  opts: StepConformanceOptions<Ctx, S>,
  t?: TestApi,
): void {
  const g = globalThis as unknown as Partial<TestApi>;
  const describe = t?.describe ?? g.describe;
  const it = t?.it ?? g.it;
  if (!describe || !it) throw new Error('runStepConformance needs describe/it globals or an explicit `t`');
  const equal = opts.equal ?? ((a: S, b: S) => assert.deepStrictEqual(a, b));

  describe('first-run step conformance', () => {
    for (const step of plan) {
      it(`${step.key}: a second run leaves the same state`, async () => {
        assert.ok(Object.hasOwn(opts.inputs, step.key), `step "${step.key}": no input supplied`);
        const input = opts.inputs[step.key];
        const ctx = await opts.makeCtx();
        // A step already done on a fresh context would never be shown as pending, and a no-op run
        // would pass every check below. Requiring false first makes the later true mean "run did it".
        assert.equal(
          await step.isDone(ctx),
          false,
          `step "${step.key}": isDone is already true on a fresh context, before any run`,
        );

        const first = await step.run(ctx, input);
        assert.equal(
          first.status,
          'done',
          `step "${step.key}" refused the supplied input: ${first.status === 'refused' ? first.message : ''}`,
        );
        const afterFirst = await opts.observe(ctx);
        assert.equal(await step.isDone(ctx), true, `step "${step.key}": isDone is false after a done run`);

        const second = await step.run(ctx, input);
        assert.equal(
          second.status,
          'done',
          `step "${step.key}" refused on repeat: ${second.status === 'refused' ? second.message : ''}`,
        );
        equal(afterFirst, await opts.observe(ctx));
        assert.equal(await step.isDone(ctx), true, `step "${step.key}": isDone is false after the repeat`);
      });
    }
  });
}
