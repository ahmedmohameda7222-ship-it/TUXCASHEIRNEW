/** Explicit owner-configured base ingredients; null is kitchen-only, never an inventory movement. */
export interface IngredientRemoval {
  readonly id: string;
  readonly label: string;
  readonly inventoryItemId: string | null;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const newUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const invalid = (): never => {
  throw new Error('Invalid removable ingredient definition or selection.');
};
export function parseIngredientRemovals(value: unknown): readonly IngredientRemoval[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 12) return invalid();
  const ids = new Set<string>(),
    labels = new Set<string>(),
    mappings = new Set<string>();
  return value.map((raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
    const row = raw as Record<string, unknown>;
    if (
      Object.keys(row).length !== 3 ||
      typeof row.id !== 'string' ||
      !newUuid.test(row.id) ||
      typeof row.label !== 'string' ||
      row.label !== row.label.trim() ||
      row.label.length < 1 ||
      row.label.length > 80 ||
      [...row.label].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ) ||
      (row.inventoryItemId !== null &&
        (typeof row.inventoryItemId !== 'string' ||
          !uuid.test(row.inventoryItemId) ||
          row.inventoryItemId === '00000000-0000-0000-0000-000000000000'))
    )
      return invalid();
    const label = row.label.toLowerCase();
    if (
      ids.has(row.id) ||
      labels.has(label) ||
      (row.inventoryItemId !== null && mappings.has(row.inventoryItemId))
    )
      return invalid();
    ids.add(row.id);
    labels.add(label);
    if (row.inventoryItemId !== null) mappings.add(row.inventoryItemId);
    return { id: row.id, label: row.label, inventoryItemId: row.inventoryItemId };
  });
}
export function resolveIngredientRemovals(
  definitions: readonly IngredientRemoval[],
  ids: readonly string[],
): readonly IngredientRemoval[] {
  if (ids.length > 12 || new Set(ids).size !== ids.length) return invalid();
  const clean = parseIngredientRemovals(definitions);
  const selected = clean.filter((def) => ids.includes(def.id));
  if (selected.length !== ids.length) return invalid();
  return selected;
}
export function assertIngredientRemovalRecipeMapping(
  definitions: readonly IngredientRemoval[],
  baseInventoryIds: readonly string[],
): void {
  for (const entry of parseIngredientRemovals(definitions)) {
    if (
      baseInventoryIds.length === 0
        ? entry.inventoryItemId !== null
        : entry.inventoryItemId === null ||
          baseInventoryIds.filter((id) => id === entry.inventoryItemId).length !== 1
    )
      invalid();
  }
}
export function withoutBaseRecipeIngredient(
  removals: readonly IngredientRemoval[] | undefined,
  inventoryItemId: string,
): boolean {
  return removals?.some((entry) => entry.inventoryItemId === inventoryItemId) ?? false;
}
export function sameIngredientRemovals(
  left: readonly IngredientRemoval[] | undefined,
  right: readonly IngredientRemoval[] | undefined,
): boolean {
  const a = left ?? [],
    b = right ?? [];
  return (
    a.length === b.length &&
    a.every((item) =>
      b.some(
        (other) =>
          other.id === item.id &&
          other.label === item.label &&
          other.inventoryItemId === item.inventoryItemId,
      ),
    )
  );
}
