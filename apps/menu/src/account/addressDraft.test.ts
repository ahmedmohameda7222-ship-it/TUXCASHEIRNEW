import { describe, expect, it } from 'vitest';
import {
  draftStorageKey,
  readAddressDraft,
  writeAddressDraft,
  clearAddressDraft,
  assertDurableNewAddressDraft,
} from './addressDraft';
const draft = {
  address: 'Street',
  buildingNumber: '12',
  apartmentNumber: '3',
  latitude: 29.95,
  longitude: 31.25,
};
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

describe('durable new-address mutation journal', () => {
  const owner = 'owner';
  const id = '11111111-1111-4111-8111-111111111111';
  const pending = { ...draft, uncertainSave: true };
  it('requires exact pending payload and correct owner/id; permits recovery of a previously missing id', () => {
    const storage = new MemoryStorage();
    const key = draftStorageKey(owner, 'new', 0);
    expect(() => assertDurableNewAddressDraft(owner, id, draft, storage, 1000)).toThrow(
      'blocking address storage',
    );
    writeAddressDraft(key, draft, storage, 1000);
    expect(() => assertDurableNewAddressDraft(owner, id, draft, storage, 1001)).toThrow(
      'blocking address storage',
    );
    writeAddressDraft(key, pending, storage, 1000);
    expect(() => assertDurableNewAddressDraft('other', id, draft, storage, 1001)).toThrow(
      'blocking address storage',
    );
    expect(() =>
      assertDurableNewAddressDraft(owner, id, { ...draft, buildingNumber: '99' }, storage, 1001),
    ).toThrow('blocking address storage');
    expect(() => assertDurableNewAddressDraft(owner, id, draft, storage, 1001)).not.toThrow();
    expect(storage.getItem(draftStorageKey(owner, 'new-id', 0))).toBe(id);
    expect(() =>
      assertDurableNewAddressDraft(
        owner,
        '22222222-2222-4222-8222-222222222222',
        draft,
        storage,
        1001,
      ),
    ).toThrow('blocking address storage');
  });
  it('fails closed when writes are denied or silently ignored', () => {
    const storage = new MemoryStorage();
    const key = draftStorageKey(owner, 'new', 0);
    writeAddressDraft(key, pending, storage, 1000);
    storage.setItem = () => {
      throw Error('denied');
    };
    expect(() => assertDurableNewAddressDraft(owner, id, draft, storage, 1001)).toThrow(
      'blocking address storage',
    );
    storage.setItem = () => undefined;
    expect(() => assertDurableNewAddressDraft(owner, id, draft, storage, 1001)).toThrow(
      'blocking address storage',
    );
  });
});
