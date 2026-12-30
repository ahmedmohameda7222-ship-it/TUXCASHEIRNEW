import type { PublicCatalogSnapshotV1, PublicCatalogSnapshotV2 } from '@tux/catalog-contracts';

export interface SupabaseSection {
  id: string;
  slug: string;
  name: string;
  description?: string;
  sort_order: number;
  is_active: boolean;
}

export type ProductSection = SupabaseSection;

export interface MenuModifier {
  id: string;
  name: string;
  price_minor: number;
  price: number;
  is_active: boolean;
  max_quantity: number | null;
  sort_order: number;
}

export interface MenuExtraOption {
  /** Existing standalone-product IDs stay stable for saved carts. Direct modifier IDs
   * use a distinct UI namespace, so product and modifier identities cannot collide. */
  id: string;
  name: string;
  price: number;
  modifierId: string;
  /** Null is unlimited in Admin; online protocol still permits at most 100 per extra. */
  maxQuantity: number | null;
  standaloneProductId?: string;
}
export interface SelectedMenuExtra extends MenuExtraOption {
  quantity: number;
}
export const menuExtraMaximum = (extra: MenuExtraOption) => Math.min(100, extra.maxQuantity ?? 100);
export const savedExtraQuantity = (extra: { readonly quantity?: number }) => extra.quantity ?? 1;
export const menuExtraLabel = (extra: { readonly name: string; readonly quantity?: number }) =>
  savedExtraQuantity(extra) === 1 ? extra.name : `${savedExtraQuantity(extra)} × ${extra.name}`;
export function menuUnitPrice(
  base: number,
  extras: readonly { readonly price: number; readonly quantity?: number }[],
  lineQuantity = 1,
): number | null {
  let minor = Math.round(base * 100);
  if (!Number.isSafeInteger(minor) || minor < 0) return null;
  for (const extra of extras) {
    const price = Math.round(extra.price * 100);
    const quantity = savedExtraQuantity(extra);
    const addition = price * quantity;
    if (
      !Number.isSafeInteger(price) ||
      price < 0 ||
      !Number.isSafeInteger(addition) ||
      addition < 0
    )
      return null;
    minor += addition;
    if (!Number.isSafeInteger(minor)) return null;
  }
  if (
    !Number.isSafeInteger(lineQuantity) ||
    lineQuantity < 1 ||
    !Number.isSafeInteger(minor * lineQuantity)
  )
    return null;
  return minor / 100;
}
export function sumMenuPrices(
  lines: readonly { unitPrice: number | null; quantity: number }[],
): number | null {
  let total = 0;
  for (const { unitPrice, quantity } of lines) {
    if (unitPrice === null) return null;
    const minor = Math.round(unitPrice * 100) * quantity;
    if (!Number.isSafeInteger(minor) || minor < 0) return null;
    total += minor;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total / 100;
}

/** Resolve saved selections against the current published options, never stored prices
 * or caller-provided modifier IDs. Removed, inactive, or duplicate choices fail closed. */
export function resolveMenuExtraSelections(
  available: readonly MenuExtraOption[],
  selected: readonly { readonly id: string; readonly quantity?: number }[],
): readonly SelectedMenuExtra[] | null {
  const selectedIds = new Set<string>();
  const result: SelectedMenuExtra[] = [];
  for (const extra of selected) {
    if (selectedIds.has(extra.id)) return null;
    const current = available.find((option) => option.id === extra.id);
    const quantity = savedExtraQuantity(extra);
    if (
      !current ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > menuExtraMaximum(current)
    )
      return null;
    selectedIds.add(extra.id);
    result.push({ ...current, quantity });
  }
  // A legacy standalone one-unit extra has a separate protocol array. All
  // quantity-bearing and direct modifiers use the explicit modifier array.
  const legacyCount = result.filter(
    (extra) => extra.standaloneProductId !== undefined && extra.quantity === 1,
  ).length;
  if (legacyCount > 20 || result.length - legacyCount > 20) return null;
  return result;
}

export function resolveMenuIngredientRemovals(
  available: readonly { id: string; label: string }[],
  selected: readonly { id: string; label: string }[],
): readonly { id: string; label: string }[] | null {
  if (new Set(selected.map((entry) => entry.id)).size !== selected.length || selected.length > 12)
    return null;
  const resolved = available.filter((entry) =>
    selected.some((value) => value.id === entry.id && value.label === entry.label),
  );
  return resolved.length === selected.length ? resolved : null;
}
export interface SupabaseProduct {
  id: string;
  slug: string;
  section_id: string;
  name: string;
  description?: string;
  price_minor: number;
  price: number;
  image_url?: string;
  image_path?: string;
  family?: string;
  is_best_seller: boolean;
  is_active: boolean;
  /** Distinct from operational availability: unpublished products are not customer-facing. */
  is_published_active?: boolean;
  is_sold_out: boolean;
  is_combo: boolean;
  removableIngredients?: readonly { id: string; label: string }[];
  sort_order: number;
}

export interface MenuProjection {
  readonly sections: readonly SupabaseSection[];
  readonly products: readonly SupabaseProduct[];
  readonly modifiersByProduct: Readonly<Record<string, readonly MenuModifier[]>>;
  readonly extrasByProduct: Readonly<Record<string, readonly MenuExtraOption[]>>;
  readonly comboBeveragesByProduct: Readonly<Record<string, readonly SupabaseProduct[]>>;
}

export function projectPublicCatalog(
  snapshot: PublicCatalogSnapshotV1 | PublicCatalogSnapshotV2,
): MenuProjection {
  const activeCategoryIds = new Set(
    snapshot.categories.filter((category) => category.active).map((category) => category.id),
  );
  const sections = snapshot.categories
    .map((category) => ({
      id: category.id,
      slug: category.slug,
      name: category.name,
      description: category.description ?? undefined,
      sort_order: category.sortOrder,
      is_active: category.active,
    }))
    .sort((left, right) => left.sort_order - right.sort_order);

  const products = snapshot.products
    .map((product) => ({
      id: product.id,
      slug: product.slug,
      section_id: product.categoryId,
      name: product.name,
      description: product.description ?? undefined,
      price_minor: product.priceMinor,
      price: product.priceMinor / 100,
      image_url: product.imageUrl ?? undefined,
      image_path: undefined,
      family: product.family ?? undefined,
      is_best_seller: product.bestSeller,
      is_active: product.active && !product.soldOut && activeCategoryIds.has(product.categoryId),
      is_published_active: product.active,
      is_sold_out: product.soldOut,
      is_combo: product.isCombo,
      ...(product.removableIngredients?.length
        ? { removableIngredients: product.removableIngredients }
        : {}),
      sort_order: product.sortOrder,
    }))
    .sort((left, right) => left.sort_order - right.sort_order);

  const modifiersById = new Map(
    snapshot.modifiers.map((modifier) => [modifier.id, modifier] as const),
  );
  const modifiersByProduct: Record<string, MenuModifier[]> = {};
  for (const link of snapshot.productModifierLinks) {
    const modifier = modifiersById.get(link.modifierId);
    if (!modifier?.active) continue;
    (modifiersByProduct[link.productId] ??= []).push({
      id: modifier.id,
      name: modifier.name,
      price_minor: modifier.priceMinor,
      price: modifier.priceMinor / 100,
      is_active: modifier.active,
      max_quantity: link.maxQuantity,
      sort_order: link.sortOrder,
    });
  }
  for (const modifiers of Object.values(modifiersByProduct)) {
    modifiers.sort((left, right) => left.sort_order - right.sort_order);
  }

  const productsById = new Map(products.map((product) => [product.id, product] as const));
  const customerProductAvailable = (
    product: SupabaseProduct | undefined,
  ): product is SupabaseProduct =>
    product !== undefined && product.is_active && activeCategoryIds.has(product.section_id);
  const extrasByProduct: Record<string, MenuExtraOption[]> = {};
  const sortedLinks = [...snapshot.productModifierLinks].sort(
    (left, right) =>
      left.productId.localeCompare(right.productId) ||
      left.sortOrder - right.sortOrder ||
      left.modifierId.localeCompare(right.modifierId),
  );
  for (const link of sortedLinks) {
    const modifier = modifiersById.get(link.modifierId);
    if (!modifier?.active) continue;
    if (modifier.standaloneProductId === null) {
      (extrasByProduct[link.productId] ??= []).push({
        id: `modifier:${modifier.id}`,
        modifierId: modifier.id,
        maxQuantity: link.maxQuantity,
        name: modifier.name,
        price: modifier.priceMinor / 100,
      });
      continue;
    }
    const standaloneProduct = productsById.get(modifier.standaloneProductId);
    if (!customerProductAvailable(standaloneProduct)) continue;
    (extrasByProduct[link.productId] ??= []).push({
      id: standaloneProduct.id,
      modifierId: modifier.id,
      standaloneProductId: standaloneProduct.id,
      maxQuantity: link.maxQuantity,
      name: modifier.name,
      price: modifier.priceMinor / 100,
    });
  }
  const comboBeveragesByProduct: Record<string, SupabaseProduct[]> = {};
  for (const option of snapshot.comboBeverageOptions) {
    const beverages = (comboBeveragesByProduct[option.comboProductId] ??= []);
    const beverage = productsById.get(option.beverageProductId);
    if (!customerProductAvailable(beverage)) continue;
    beverages.push(beverage);
  }

  const customerAvailableProducts = products.map((product) => {
    if (!product.is_combo) return product;
    const hasAvailableBeverage = (comboBeveragesByProduct[product.id]?.length ?? 0) > 0;
    return hasAvailableBeverage ? product : { ...product, is_active: false };
  });

  return {
    sections,
    products: customerAvailableProducts,
    modifiersByProduct,
    extrasByProduct,
    comboBeveragesByProduct,
  };
}
