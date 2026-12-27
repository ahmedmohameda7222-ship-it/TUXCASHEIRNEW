/** Keep the legacy numeric array. A versioned tombstone explicitly invalidates
 * a previously cached known cost; an item that never had cost state starts at v0. */
export function inventoryCostProjection(
  items: readonly { id: string }[],
  rows: readonly Record<string, unknown>[],
): {
  costs: { itemId: string; weightedUnitCostMinor: number }[];
  unknownCostItemIds: string[];
  costVersions: { itemId: string; version: number }[];
} {
  const itemIds = new Set(items.map((item) => item.id));
  const costs: { itemId: string; weightedUnitCostMinor: number }[] = [];
  const knownCostIds = new Set<string>();
  const versions = new Map<string, number>();
  for (const row of rows) {
    const itemId = String(row.inventory_item_id);
    if (!itemIds.has(itemId)) continue;
    const rawVersion = row.version;
    if (
      typeof rawVersion !== 'number' &&
      (typeof rawVersion !== 'string' || rawVersion.trim() === '')
    )
      throw new TypeError('Inventory cost version must be numeric.');
    const dbVersion = Number(rawVersion);
    if (
      !Number.isSafeInteger(dbVersion) ||
      dbVersion < 0 ||
      !Number.isSafeInteger(dbVersion + 1) ||
      versions.has(itemId)
    )
      throw new TypeError('Inventory cost version is invalid.');
    // The existing DB permits version zero; only absent rows use wire revision zero.
    versions.set(itemId, dbVersion + 1);
    const raw = row.weighted_unit_cost_minor;
    if (raw == null) continue;
    if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === ''))
      throw new TypeError('Inventory weighted cost must be numeric.');
    const weightedUnitCostMinor = Number(raw);
    if (!Number.isFinite(weightedUnitCostMinor) || weightedUnitCostMinor < 0)
      throw new TypeError('Inventory weighted cost projection is invalid.');
    knownCostIds.add(itemId);
    costs.push({ itemId, weightedUnitCostMinor });
  }
  return {
    costs,
    unknownCostItemIds: [...itemIds].filter((id) => !knownCostIds.has(id)),
    costVersions: [...itemIds].map((itemId) => ({ itemId, version: versions.get(itemId) ?? 0 })),
  };
}
