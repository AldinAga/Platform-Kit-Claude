import { describe, expect, it } from 'vitest';
import { findKey, type KeySet } from './keyset.js';

const entry = {
  key_id: 'sig-1',
  public_key: 'pk-1',
  active_from: '2026-01-01T00:00:00Z',
  active_until: '2026-06-01T00:00:00Z',
};
const keySet: KeySet = { keys: [entry, { ...entry, key_id: 'open', active_until: null }] };
const at = (s: string) => new Date(s);

describe('findKey', () => {
  it('honours active_from inclusively', () => {
    expect(findKey(keySet, 'sig-1', at('2026-01-01T00:00:00Z'))).toEqual(entry);
    expect(findKey(keySet, 'sig-1', at('2025-12-31T23:59:59.999Z'))).toBeNull();
  });
  it('honours active_until inclusively', () => {
    expect(findKey(keySet, 'sig-1', at('2026-06-01T00:00:00Z'))).toEqual(entry);
    expect(findKey(keySet, 'sig-1', at('2026-06-01T00:00:00.001Z'))).toBeNull();
  });
  it('treats active_until null as open-ended', () => {
    expect(findKey(keySet, 'open', at('2099-01-01T00:00:00Z'))?.key_id).toBe('open');
  });
  it('returns null for an unknown key id', () => {
    expect(findKey(keySet, 'nope', at('2026-03-01T00:00:00Z'))).toBeNull();
  });
  it('returns null for an invalid instant instead of matching', () => {
    expect(findKey(keySet, 'open', new Date('garbage'))).toBeNull();
  });
});
