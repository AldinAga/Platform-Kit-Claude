import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** One named case of a section. Later tasks narrow the per-section shapes they replay. */
export interface VectorCase {
  name: string;
  [key: string]: unknown;
}

export interface PfrVectorsV1 {
  version: number;
  endpoint: { baseUrl: string; apiKey: string; envVarName: string };
  amounts: VectorCase[];
  requests: VectorCase[];
  responses: VectorCase[];
  storedPayloads: VectorCase[];
  retry: VectorCase[];
  validation: VectorCase[];
  mock: VectorCase[];
}

/** Minimum cases per section, from the Task 1 report. A shorter file means a section was lost. */
export const VECTOR_FLOORS = {
  amounts: 9,
  requests: 8,
  responses: 12,
  storedPayloads: 6,
  retry: 3,
  validation: 7,
  mock: 2,
} as const;

export const VECTORS_PATH = resolve(process.cwd(), 'vectors/pfr-v1.json');

/** Parses the vectors and throws if any section is missing or below its floor. */
export function loadVectors(raw: string = readFileSync(VECTORS_PATH, 'utf8')): PfrVectorsV1 {
  const v = JSON.parse(raw) as PfrVectorsV1;
  for (const [section, floor] of Object.entries(VECTOR_FLOORS)) {
    const cases = (v as unknown as Record<string, unknown>)[section];
    if (!Array.isArray(cases) || cases.length < floor) {
      throw new Error(
        `vectors section "${section}" has ${Array.isArray(cases) ? cases.length : 'no'} cases, floor is ${floor}`,
      );
    }
  }
  return v;
}
