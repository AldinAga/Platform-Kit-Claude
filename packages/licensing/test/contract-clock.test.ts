import { describe, expect, it } from 'vitest';
import { runLicenseContract, type LicenseContractOptions } from '../src/contract.js';
import { EMPTY_MEMORY, evaluateLicense, type VerifierMemory } from '../src/index.js';

type Case = { name: string; fn: () => void | Promise<void> };

// Runs the contract against a fake runner and returns the clock cases by name.
function collect(options: LicenseContractOptions): Case[] {
  const cases: Case[] = [];
  let suite = '';
  runLicenseContract(
    { describe: (name, fn) => { suite = name; fn(); }, it: (name, fn) => { if (suite === 'local clock contract') cases.push({ name, fn }); } },
    options,
  );
  return cases;
}

const outcome = async (c: Case) => {
  try {
    await c.fn();
    return 'pass';
  } catch (e) {
    return (e as Error).message;
  }
};

// A product wired like the contract wants: memory kept in a store between evaluations.
function wiring(persist: boolean): LicenseContractOptions {
  let stored: VerifierMemory = { ...EMPTY_MEMORY };
  return {
    reset: () => { stored = { ...EMPTY_MEMORY }; },
    evaluate: ({ envelope, installationId, keySet, now }) => {
      const r = evaluateLicense({ envelope, installationId, keySet, memory: stored, now });
      if (persist && r.state !== 'INVALID') stored = r.memory;
      return r;
    },
  };
}

describe('runLicenseContract: local clock cases', () => {
  it('has three cases, and they pass against the library alone', async () => {
    const cases = collect({});
    expect(cases).toHaveLength(3);
    for (const c of cases) expect(await outcome(c)).toBe('pass');
  });

  it('a product that stores the memory it gets back passes', async () => {
    for (const c of collect(wiring(true))) expect(await outcome(c)).toBe('pass');
  });

  it('a product that does NOT store the memory fails every case', async () => {
    const cases = collect(wiring(false));
    for (const c of cases) expect(await outcome(c)).not.toBe('pass');
  });

  it('a product that stores only revision and issue time (a merge of named fields without highestNow) fails', async () => {
    let stored: VerifierMemory = { ...EMPTY_MEMORY };
    const cases = collect({
      reset: () => { stored = { ...EMPTY_MEMORY }; },
      evaluate: ({ envelope, installationId, keySet, now }) => {
        const r = evaluateLicense({ envelope, installationId, keySet, memory: stored, now });
        if (r.state !== 'INVALID') stored = { highestRevision: r.memory.highestRevision, maxIssuedAt: r.memory.maxIssuedAt, lastServerTime: r.memory.lastServerTime };
        return r;
      },
    });
    for (const c of cases) expect(await outcome(c)).not.toBe('pass');
  });

  it('`evaluate` without `reset` is refused', () => {
    expect(() => collect({ evaluate: wiring(true).evaluate })).toThrow(/needs `reset`/);
  });
});
