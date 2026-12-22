import { runLicenseContract, type LicenseContractTestApi } from '../src/contract.js';
import { EMPTY_MEMORY, evaluateLicense, type KeySet, type VerifierMemory } from '../src/index.js';

// Everything after the marker is copied verbatim into README.md ("Primer"); consumer-example.test.ts runs it against
// the contract and fails when the README block differs, so the example cannot go stale.
// --- example ---
// Stand-in for the product's database: the memory is one JSON column.
const db = { memory: null as string | null };
const stored = (): VerifierMemory => (db.memory ? (JSON.parse(db.memory) as VerifierMemory) : { ...EMPTY_MEMORY });
const later = (a?: string | null, b?: string | null) => (a && b ? (Date.parse(a) >= Date.parse(b) ? a : b) : (a ?? b ?? null));

// The copy with the newer maxIssuedAt owns highestNow, so a newer licence ends a watermark left by a wrong clock.
// Merging every field by the larger value would keep the old watermark and lock an honest user.
function mergeMemory(a: VerifierMemory, b: VerifierMemory): VerifierMemory {
  const [x, y] = [Date.parse(a.maxIssuedAt ?? '') || 0, Date.parse(b.maxIssuedAt ?? '') || 0];
  return {
    highestRevision: Math.max(a.highestRevision, b.highestRevision),
    maxIssuedAt: later(a.maxIssuedAt, b.maxIssuedAt),
    lastServerTime: later(a.lastServerTime, b.lastServerTime),
    highestNow: x === y ? later(a.highestNow, b.highestNow) : (x > y ? a : b).highestNow ?? null,
  };
}

class LicenceService {
  private cache: VerifierMemory | null = null; // RAM is only a cache; the database is the truth

  async evaluate(envelope: unknown, installationId: string, keySet: KeySet, now: Date) {
    const memory = (this.cache ??= stored());
    const result = evaluateLicense({ envelope, installationId, keySet, memory, now });
    if (result.state !== 'INVALID') {
      // In production the read of stored() and this write share ONE transaction.
      this.cache = mergeMemory(stored(), result.memory);
      db.memory = JSON.stringify(this.cache);
    }
    return result;
  }
}

let service = new LicenceService();

export function registerClockContract(t: LicenseContractTestApi): void {
  runLicenseContract(t, {
    // The product's real path: load the memory, evaluateLicense, store what it returns, return the result.
    evaluate: ({ envelope, installationId, keySet, now }) => service.evaluate(envelope, installationId, keySet, now),
    // Empty database before each case.
    reset: () => {
      db.memory = null;
      service = new LicenceService();
    },
    // A process restart: drop every RAM copy; the next evaluate reads the database.
    restart: () => {
      service = new LicenceService();
    },
  });
}
