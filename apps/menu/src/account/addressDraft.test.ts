import { describe, expect, it } from 'vitest';
import {
  draftStorageKey,
  readAddressDraft,
  writeAddressDraft,
  clearAddressDraft,
} from './addressDraft';
const draft = { address: 'Street', buildingNumber: '12', latitude: 29.95, longitude: 31.25 };
class MemoryStorage {
  rows = new Map<string, string>();
  getItem(key: string) {
    return this.rows.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.rows.set(key, value);
  }
  removeItem(key: string) {
    this.rows.delete(key);
  }
}
describe('address drafts', () => {
  it('scopes restore to owner and revision and expires it', () => {
    const storage = new MemoryStorage();
    const key = draftStorageKey('owner', 'new', 0);
    writeAddressDraft(key, draft, storage, 1000);
    expect(readAddressDraft(key, storage, 1001)).toEqual(draft);
    expect(readAddressDraft(draftStorageKey('other', 'new', 0), storage, 1001)).toBeNull();
    expect(readAddressDraft(draftStorageKey('owner', 'new', 1), storage, 1001)).toBeNull();
    expect(readAddressDraft(key, storage, 1000 + 86400001)).toBeNull();
  });
  it('supports explicit discard', () => {
    const storage = new MemoryStorage();
    const key = draftStorageKey('owner', 'new', 0);
    writeAddressDraft(key, draft, storage, 2000);
    clearAddressDraft(key, storage);
    expect(readAddressDraft(key, storage, 2001)).toBeNull();
  });
});
