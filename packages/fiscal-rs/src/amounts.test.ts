import { describe, expect, it } from 'vitest';
import { loadVectors } from '../test/vectors.js';
import { minorToPfrAmount } from './amounts.js';

interface AmountCase {
  name: string;
  minor: number;
  decimal: number;
}

describe('minorToPfrAmount', () => {
  it('minorToPfrAmount returns the recorded decimal for every amounts vector', () => {
    const cases = loadVectors().amounts as unknown as AmountCase[];
    expect(cases.length).toBeGreaterThanOrEqual(9);
    for (const c of cases) {
      expect(minorToPfrAmount(c.minor), c.name).toBe(c.decimal);
    }
  });
});
