import { describe, expect, it } from 'vitest';
import { firstPendingStep, type StepDefinition } from './index.js';

interface Ctx {
  done: Set<string>;
  skipped: Set<string>;
}

function step(key: string, skippable: boolean): StepDefinition<Ctx> {
  return {
    key,
    title: key,
    skippable,
    isDone: async (c) => c.done.has(key),
    isSkipped: async (c) => c.skipped.has(key),
    run: async (c) => {
      c.done.add(key);
      return { status: 'done', resultRef: null };
    },
  };
}

const ctx = (done: string[] = [], skipped: string[] = []): Ctx => ({
  done: new Set(done),
  skipped: new Set(skipped),
});

describe('firstPendingStep', () => {
  const plan = [step('a', false), step('b', true), step('c', false)];

  it('firstPendingStep skips done and skipped steps', async () => {
    expect(await firstPendingStep(plan, ctx())).toBe('a');
    expect(await firstPendingStep(plan, ctx(['a']))).toBe('b');
    expect(await firstPendingStep(plan, ctx(['a'], ['b']))).toBe('c');
    expect(await firstPendingStep(plan, ctx(['a', 'c'], ['b']))).toBeNull();
  });

  it('a non-skippable step is pending even if isSkipped says true', async () => {
    expect(await firstPendingStep(plan, ctx([], ['a']))).toBe('a');
  });

  it('a step without isSkipped is never treated as skipped', async () => {
    const bare: StepDefinition<Ctx> = { ...step('x', true), isSkipped: undefined };
    expect(await firstPendingStep([bare], ctx([], ['x']))).toBe('x');
  });

  it('an empty plan has no pending step', async () => {
    expect(await firstPendingStep([], ctx())).toBeNull();
  });

  it('returns the first pending step in plan order, not the last', async () => {
    expect(await firstPendingStep(plan, ctx(['b']))).toBe('a');
  });
});
