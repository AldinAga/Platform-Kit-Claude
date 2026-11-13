import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VECTOR_FLOORS, VECTORS_PATH, loadVectors } from './vectors.js';

// Recorded once from the old POS code (Task 1). The POS repo pins the same value.
const POS_VECTORS_SHA256 = '58a2710c2fdde21af764d07bf2cf2495315dafbfbad5e9658279f07b93fe6650';

describe('vectors', () => {
  it('vectors file is byte-identical to the POS characterisation file', () => {
    const digest = createHash('sha256').update(readFileSync(VECTORS_PATH)).digest('hex');
    expect(digest).toBe(POS_VECTORS_SHA256);
  });

  it('loads with every section at or above its floor', () => {
    const v = loadVectors();
    for (const [section, floor] of Object.entries(VECTOR_FLOORS)) {
      expect((v as unknown as Record<string, unknown[]>)[section].length).toBeGreaterThanOrEqual(floor);
    }
  });

  it('loadVectors enforces the floors', () => {
    const good = JSON.parse(readFileSync(VECTORS_PATH, 'utf8')) as Record<string, unknown[]>;
    expect(() => loadVectors(JSON.stringify(good))).not.toThrow();
    // One section one case short must throw, naming the section: every section is checked alone.
    for (const [section, floor] of Object.entries(VECTOR_FLOORS)) {
      const short = { ...good, [section]: good[section].slice(0, floor - 1) };
      expect(() => loadVectors(JSON.stringify(short)), section).toThrow(`"${section}"`);
    }
    const missing: Record<string, unknown> = { ...good };
    delete missing.mock;
    expect(() => loadVectors(JSON.stringify(missing))).toThrow('"mock"');
  });
});
