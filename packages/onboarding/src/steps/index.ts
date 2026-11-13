// Browser-safe entry: nothing here may import a `node:` builtin. The conformance helper lives in
// ./conformance (Node-only) because it needs node:assert.

/** Outcome of running a step. A refusal is an expected answer (bad input), not an exception. */
export type StepResult = { status: 'done'; resultRef: string | null } | { status: 'refused'; message: string };

export interface StepDefinition<Ctx> {
  key: string;
  title: string;
  /** Whether the owner may leave this step for later. */
  skippable: boolean;
  /** Derived from the product's own data, so a repeat visit sees the truth, not a stored flag. */
  isDone(ctx: Ctx): Promise<boolean>;
  /**
   * Whether the owner chose to skip this step. Only read when `skippable` is true: a required
   * step stays pending no matter what this says. Absent means "never skipped".
   */
  isSkipped?(ctx: Ctx): Promise<boolean>;
  /** Must be idempotent: a second run with the same input leaves the same state. */
  run(ctx: Ctx, input: unknown): Promise<StepResult>;
}

export type FirstRunPlan<Ctx> = StepDefinition<Ctx>[];

/** Key of the first step that is neither done nor (skippable and skipped), or null when finished. */
export async function firstPendingStep<Ctx>(plan: FirstRunPlan<Ctx>, ctx: Ctx): Promise<string | null> {
  for (const step of plan) {
    if (await step.isDone(ctx)) continue;
    if (step.skippable && step.isSkipped && (await step.isSkipped(ctx))) continue;
    return step.key;
  }
  return null;
}
