import type { CatalogJsonObject, CatalogJsonValue } from '@tux/admin-contracts';

export type CatalogDefinitionCollection = 'categories' | 'modifiers';

function objectValue(value: CatalogJsonValue | undefined): CatalogJsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('catalog_bundle_invalid');
  }
  return value;
}

export function catalogDefinitionsFromBundle(
  bundle: CatalogJsonObject,
  collection: CatalogDefinitionCollection,
): CatalogJsonObject[] {
  const snapshot = objectValue(bundle['snapshot']);
  const definitions = snapshot[collection];
  if (!Array.isArray(definitions)) throw new Error('catalog_bundle_invalid');
  return definitions.map(objectValue);
}
