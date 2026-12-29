import type { SavedAddressDraft } from './savedAddressContract';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const prefix = 'tux-address-draft:v1:';
export const draftStorageKey = (owner: string, id: string, revision: number) =>
  prefix + encodeURIComponent(owner) + ':' + encodeURIComponent(id) + ':' + revision;
function session(): Store | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}
export function readAddressDraft(
  key: string,
  storage: Store | undefined = session(),
  now = Date.now(),
): SavedAddressDraft | null {
  try {
    const row = JSON.parse(storage?.getItem(key) ?? 'null');
    if (!row || typeof row.time !== 'number' || now - row.time > 86400000 || now < row.time) {
      storage?.removeItem(key);
      return null;
    }
    const d = row.draft;
    if (
      !d ||
      typeof d.address !== 'string' ||
      typeof d.buildingNumber !== 'string' ||
      (d.apartmentNumber != null && typeof d.apartmentNumber !== 'string') ||
      (d.landmark != null && typeof d.landmark !== 'string') ||
      (d.latitude !== null &&
        (typeof d.latitude !== 'number' ||
          !Number.isFinite(d.latitude) ||
          Math.abs(d.latitude) > 90)) ||
      (d.longitude !== null &&
        (typeof d.longitude !== 'number' ||
          !Number.isFinite(d.longitude) ||
          Math.abs(d.longitude) > 180))
    )
      return null;
    return d;
  } catch {
    return null;
  }
}
export function writeAddressDraft(
  key: string,
  draft: SavedAddressDraft,
  storage: Store | undefined = session(),
  now = Date.now(),
) {
  try {
    storage?.setItem(key, JSON.stringify({ time: now, draft }));
  } catch {
    /* unavailable */
  }
}
export function clearAddressDraft(key: string, storage: Store | undefined = session()) {
  try {
    storage?.removeItem(key);
  } catch {
    /* unavailable */
  }
}
export function clearOwnerAddressDrafts(owner: string) {
  try {
    const store = window.sessionStorage;
    const start = prefix + encodeURIComponent(owner) + ':';
    for (let i = store.length - 1; i >= 0; i--) {
      const key = store.key(i);
      if (key?.startsWith(start)) store.removeItem(key);
    }
  } catch {
    /* unavailable */
  }
}

export function newAddressDraftId(owner: string): string {
  const key = draftStorageKey(owner, 'new-id', 0);
  try {
    const store = window.sessionStorage;
    const existing = store.getItem(key);
    if (existing && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(existing)) return existing;
    const id = crypto.randomUUID();
    store.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}
export function clearNewAddressDraftId(owner: string) {
  clearAddressDraft(draftStorageKey(owner, 'new-id', 0));
}
