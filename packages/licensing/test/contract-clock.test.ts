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

// A product wired like the contract wants: memory kept in a durable store between evaluations (async, like a database).
function wiring(mode: 'durable' | 'none' | 'ram' | 'three-fields' | 'max-merge'): LicenseContractOptions {
  let disk: VerifierMemory = { ...EMPTY_MEMORY };
  let ram: VerifierMemory | null = null;
  const tick = () => new Promise((r) => setTimeout(r, 1));
  return {
    reset: async () => { await tick(); disk = { ...EMPTY_MEMORY }; ram = null; },
    restart: async () => { await tick(); ram = null; },
    evaluate: async ({ envelope, installationId, keySet, now }) => {
      await tick();
      const memory = mode === 'ram' ? (ram ?? { ...EMPTY_MEMORY }) : disk;
      const r = evaluateLicense({ envelope, installationId, keySet, memory, now });
      if (r.state === 'INVALID' || mode === 'none') return r;
      if (mode === 'ram') ram = r.memory;
      else if (mode === 'three-fields') disk = { highestRevision: r.memory.highestRevision, maxIssuedAt: r.memory.maxIssuedAt, lastServerTime: r.memory.lastServerTime };
      else if (mode === 'max-merge') {
        const later = (a?: string | null, b?: string | null) => (a && b ? (Date.parse(a) >= Date.parse(b) ? a : b) : (a ?? b ?? null));
        disk = { highestRevision: Math.max(disk.highestRevision, r.memory.highestRevision), maxIssuedAt: later(disk.maxIssuedAt, r.memory.maxIssuedAt), lastServerTime: later(disk.lastServerTime, r.memory.lastServerTime), highestNow: later(disk.highestNow, r.memory.highestNow) };
      } else disk = r.memory;
      return r;
    },
  };
}

describe('runLicenseContract: local clock cases', () => {
  it('has four cases, and they pass against the library alone', async () => {
    const cases = collect({});
    expect(cases).toHaveLength(4);
    for (const c of cases) expect(await outcome(c)).toBe('pass');
  });

  it('a product that stores the memory durably (async store) passes every case', async () => {
    for (const c of collect(wiring('durable'))) expect(await outcome(c)).toBe('pass');
  });

  it.each([
    ['does not store the memory at all', 'none', 4],
    ['keeps it only in RAM (lost on restart)', 'ram', 4],
    ['stores only the three old fields', 'three-fields', 4],
  ] as const)('a product that %s fails', async (_label, mode, failing) => {
    const results: string[] = [];
    for (const c of collect(wiring(mode))) results.push(await outcome(c)); // one after another: they share one store
    expect(results.filter((r) => r !== 'pass')).toHaveLength(failing);
  });

  it('a product that merges by the larger value fails the recovery case, and only it', async () => {
    const cases = collect(wiring('max-merge'));
    const results: (readonly [string, string])[] = [];
    for (const c of cases) results.push([c.name, await outcome(c)] as const);
    expect(results.filter(([, r]) => r !== 'pass').map(([n]) => n)).toEqual([expect.stringMatching(/newer signed licence ends a watermark/)]);
  });

  it('`evaluate` without `reset` and `restart` is refused', () => {
    expect(() => collect({ evaluate: wiring('durable').evaluate })).toThrow(/needs `reset`/);
    expect(() => collect({ evaluate: wiring('durable').evaluate, reset: () => undefined })).toThrow(/needs `reset`/);
  });
});
