import { describe, expect, it } from 'vitest';
import { runStepConformance, type StepConformanceOptions } from './conformance.js';
import type { FirstRunPlan, StepDefinition } from './index.js';

interface Db {
  rows: string[];
  names: Map<string, string>;
}

const newDb = async (): Promise<Db> => ({ rows: [], names: new Map() });

/** Upsert by key: running it twice leaves the same state. */
const idempotent: StepDefinition<Db> = {
  key: 'venue',
  title: 'Venue',
  skippable: false,
  isDone: async (db) => db.names.has('venue'),
  run: async (db, input) => {
    db.names.set('venue', String(input));
    return { status: 'done', resultRef: 'venue-1' };
  },
};

/** Appends a row on every run: the classic double-click duplicate. */
const appender: StepDefinition<Db> = {
  key: 'tables',
  title: 'Tables',
  skippable: true,
  isDone: async (db) => db.rows.length > 0,
  run: async (db, input) => {
    db.rows.push(String(input));
    return { status: 'done', resultRef: null };
  },
};

function opts(inputs: Record<string, unknown>): StepConformanceOptions<Db, Db> {
  return {
    makeCtx: newDb,
    inputs,
    // Copy, so the second observation is not the same live object as the first.
    observe: async (db) => ({ rows: [...db.rows], names: new Map(db.names) }),
  };
}

/** Runs the suite with a collecting `it`, so a failing case is data here instead of a red test. */
async function run(plan: FirstRunPlan<Db>, o: StepConformanceOptions<Db, Db>) {
  const cases: { name: string; fn: () => Promise<void> | void }[] = [];
  runStepConformance(plan, o, {
    describe: (_n, fn) => fn(),
    it: (name, fn) => {
      cases.push({ name, fn });
    },
  });
  const failed: { name: string; error: string }[] = [];
  for (const c of cases) {
    try {
      await c.fn();
    } catch (e) {
      failed.push({ name: c.name, error: (e as Error).message });
    }
  }
  expect(cases.length).toBeGreaterThan(0);
  return { names: cases.map((c) => c.name), failed };
}

describe('runStepConformance under the real runner', () => {
  runStepConformance([idempotent], opts({ venue: 'Cafe' }), { describe, it });
});

describe('the step conformance suite', () => {
  it('passes an idempotent plan', async () => {
    const r = await run([idempotent], opts({ venue: 'Cafe' }));
    expect(r.failed).toEqual([]);
  });

  it('conformance flags a non-idempotent step', async () => {
    const r = await run([idempotent, appender], opts({ venue: 'Cafe', tables: 'T1' }));
    expect(r.failed.map((f) => f.name)).toEqual([expect.stringContaining('tables')]);
  });

  it('names the step and the refusal message when the first run is refused', async () => {
    const refuser: StepDefinition<Db> = {
      ...idempotent,
      key: 'strict',
      run: async () => ({ status: 'refused', message: 'name is required' }),
    };
    const r = await run([refuser], opts({ strict: null }));
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].error).toContain('strict');
    expect(r.failed[0].error).toContain('name is required');
  });

  it('fails a step that refuses on repeat after succeeding once', async () => {
    let calls = 0;
    const flaky: StepDefinition<Db> = {
      ...idempotent,
      key: 'flaky',
      // Pending until the first run, done from then on, so only the refusal on repeat can fail this case.
      isDone: async () => calls > 0,
      run: async () => (++calls === 1 ? { status: 'done', resultRef: null } : { status: 'refused', message: 'already exists' }),
    };
    const r = await run([flaky], opts({ flaky: 1 }));
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].error).toContain('already exists');
  });

  it('fails a step that is already done on a fresh context', async () => {
    // isDone always true and run a no-op: idempotent by construction, so every other check passes,
    // yet the step can never be shown as pending and proves nothing about run.
    const hollow: StepDefinition<Db> = {
      ...idempotent,
      key: 'hollow',
      isDone: async () => true,
      run: async () => ({ status: 'done', resultRef: null }),
    };
    const r = await run([hollow], opts({ hollow: 1 }));
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].error).toContain('hollow');
    expect(r.failed[0].error).toContain('fresh');
  });

  it('fails a step whose isDone is false after it ran', async () => {
    const liar: StepDefinition<Db> = { ...idempotent, key: 'liar', isDone: async () => false };
    const r = await run([liar], opts({ liar: 1 }));
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].error).toContain('isDone');
  });

  it('fails when the product supplies no input for a step', async () => {
    const r = await run([idempotent], opts({}));
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].error).toContain('venue');
  });

  it('uses the product-supplied equality when given', async () => {
    // A product may treat row order or timestamps as noise; its comparison decides.
    const r = await run([appender], { ...opts({ tables: 'T1' }), equal: () => {} });
    expect(r.failed).toEqual([]);
  });

  it('runs every step on a fresh context', async () => {
    const seen: Db[] = [];
    const o = opts({ venue: 'Cafe', tables: 'T1' });
    await run([idempotent, idempotent2()], {
      ...o,
      makeCtx: async () => {
        const d = await newDb();
        seen.push(d);
        return d;
      },
    });
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(2);
  });
});

function idempotent2(): StepDefinition<Db> {
  return { ...idempotent, key: 'tables' };
}
