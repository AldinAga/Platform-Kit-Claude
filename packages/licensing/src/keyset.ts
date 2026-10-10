export interface PublicKeyEntry {
  key_id: string;
  public_key: string;
  active_from: string;
  active_until: string | null;
}

export interface KeySet {
  keys: PublicKeyEntry[];
}

/**
 * Finds the key that was active at `at`, bounds inclusive. Keys are bound to a
 * moment (the licence's issued_at) so a retired key cannot validate licences
 * issued after its retirement, and a not-yet-active key cannot validate older ones.
 */
export function findKey(keySet: KeySet, keyId: string, at: Date): PublicKeyEntry | null {
  const t = at.getTime();
  // An unparsable instant must not match anything; NaN fails every comparison below,
  // but saying so explicitly keeps that from depending on how the checks are written.
  if (Number.isNaN(t)) return null;
  for (const entry of keySet.keys) {
    if (entry.key_id !== keyId) continue;
    const from = Date.parse(entry.active_from);
    const until = entry.active_until === null ? Infinity : Date.parse(entry.active_until);
    if (from <= t && t <= until) return entry;
  }
  return null;
}
