import {
  parseIngredientRemovals,
  assertIngredientRemovalRecipeMapping,
  sameIngredientRemovals,
  type IngredientRemoval,
} from '@tux/domain';
import type {
  CatalogCategorySummary,
  CatalogJsonObject,
  CatalogProductDetail,
} from '@tux/admin-contracts';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ImagePlus } from 'lucide-react';
import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import {
  buildProductAdvancedDraft,
  parseQuantityToMicros,
  readProductAdvancedModel,
  type ProductAdvancedDraft,
} from './catalogAdvancedDraft';
import { ProductInventoryUsage } from './ProductInventoryUsage';

export { formatQuantityMicrosForInput, parseQuantityToMicros } from './catalogAdvancedDraft';
export type ProductEditorDraft = {
  product: CatalogProductDetail;
  advanced?: ProductAdvancedDraft;
};
export type ProductEditorProps = {
  product: CatalogProductDetail;
  categories?: readonly CatalogCategorySummary[];
  canEdit: boolean;
  canPrice: boolean;
  advancedBundle?: CatalogJsonObject | null;
  advancedLoadError?: boolean;
  busy?: boolean;
  isNew?: boolean;
  onRequestAdvanced?(): void | Promise<void>;
  onPublish(value: ProductEditorDraft): void | Promise<void>;
  onCancel?(): void;
  onDelete?(): Promise<void>;
  onDirtyChange?(dirty: boolean): void;
  onUploadImage?(file: File): Promise<{ imageKey: string; publicUrl: string }>;
};
const MAX_POSTGRES_INTEGER = 2_147_483_647;

export function formatEgpMinor(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_POSTGRES_INTEGER) {
    throw new Error('invalid_price_minor');
  }
  const pounds = Math.floor(value / 100);
  const piasters = value % 100;
  return `${pounds}.${String(piasters).padStart(2, '0')}`;
}

export function parseEgpToMinor(value: string): number {
  const normalized = value.trim();
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error('invalid_price');

  const pounds = Number(match[1]);
  const fraction = match[2] ?? '';
  const piasters = fraction.length === 0 ? 0 : Number(fraction.padEnd(2, '0'));
  const minor = pounds * 100 + piasters;
  if (!Number.isSafeInteger(minor) || minor < 0 || minor > MAX_POSTGRES_INTEGER) {
    throw new Error('invalid_price');
  }
  return minor;
}

export function ProductEditor({
  product,
  categories = [],
  canEdit,
  canPrice,
  advancedBundle = null,
  advancedLoadError = false,
  busy = false,
  isNew = false,
  onRequestAdvanced,
  onPublish,
  onCancel,
  onDelete,
  onDirtyChange,
  onUploadImage,
}: ProductEditorProps) {
  const [name, setName] = useState(product.name);
  const [description, setDescription] = useState(product.description ?? '');
  const [price, setPrice] = useState(() =>
    isNew && product.priceMinor === 0 ? '' : formatEgpMinor(product.priceMinor),
  );
  const [categoryId, setCategoryId] = useState(product.categoryId);
  const [family, setFamily] = useState(product.family);
  const [bestSeller, setBestSeller] = useState(product.bestSeller);
  const [status, setStatus] = useState(product.soldOut ? 'Sold out' : 'Available');
  const [combo, setCombo] = useState(product.isCombo);
  const [imageKey, setImageKey] = useState(product.imageKey);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [selectedImage, setSelectedImage] = useState<File | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [modifierState, setModifierState] = useState<
    Record<string, { linked: boolean; maxQuantity: string }>
  >({});
  const [comboState, setComboState] = useState<Record<string, boolean>>({});
  const [recipeState, setRecipeState] = useState<Record<string, string>>({});
  const [removableIngredients, setRemovableIngredients] = useState<readonly IngredientRemoval[]>(
    product.removableIngredients ?? [],
  );
  const [removalsEdited, setRemovalsEdited] = useState(false);
  const model = useMemo(
    () => (advancedBundle ? readProductAdvancedModel(advancedBundle, product.id) : null),
    [advancedBundle, product.id],
  );
  const readOnly = !canEdit || busy || imageBusy || pending;
  const priceReadOnly = readOnly || !canPrice;
  const recipeDraftInvalid = Object.values(recipeState).some((raw) => {
    if (/^0(?:\\.0{1,6})?$/.test(raw.trim())) return false;
    try {
      parseQuantityToMicros(raw);
      return false;
    } catch {
      return true;
    }
  });
  const recipeOptions = (model?.inventoryItems ?? []).filter((item) => {
    if (!Object.hasOwn(recipeState, item.inventoryItemId)) return (item.quantityMicros ?? 0) > 0;
    try {
      return parseQuantityToMicros(recipeState[item.inventoryItemId]!) > 0;
    } catch {
      return false;
    }
  });
  type RecipeOption = (typeof recipeOptions)[number];
  const recipeChoiceBlocked = (
    item: RecipeOption,
    current: readonly IngredientRemoval[],
    editingId?: string,
  ) => {
    const label = item.name.trim();
    return (
      label.length === 0 ||
      label.length > 80 ||
      [...label].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ) ||
      current.some(
        (entry) =>
          entry.id !== editingId &&
          (entry.inventoryItemId === item.inventoryItemId ||
            entry.label.trim().toLowerCase() === label.toLowerCase()),
      )
    );
  };
  const availableRecipeOptions = recipeOptions.filter(
    (item) => !recipeChoiceBlocked(item, removableIngredients),
  );
  const hasMappedRemoval = removableIngredients.some((entry) => entry.inventoryItemId !== null);
  const allowKitchenOnly = !recipeDraftInvalid && recipeOptions.length === 0 && !hasMappedRemoval;
  const updateRemoval = (id: string, patch: Partial<IngredientRemoval>) => {
    setRemovalsEdited(true);
    setRemovableIngredients((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    );
  };
  function chooseRecipeRemoval(inventoryItemId: string, editingId?: string) {
    const item = recipeOptions.find((option) => option.inventoryItemId === inventoryItemId);
    if (!item || readOnly || recipeDraftInvalid) return;
    const newId = editingId ?? crypto.randomUUID();
    setRemovalsEdited(true);
    setRemovableIngredients((current) => {
      const existing = current.find((entry) => entry.id === editingId);
      // Keeping the existing binding must not overwrite an established customer label.
      if (
        existing?.inventoryItemId === inventoryItemId ||
        (editingId !== undefined && !existing) ||
        (editingId === undefined && current.length >= 12) ||
        recipeChoiceBlocked(item, current, editingId)
      )
        return current;
      const next = { id: newId, label: item.name.trim(), inventoryItemId };
      return existing
        ? current.map((entry) => (entry.id === editingId ? next : entry))
        : [...current, next];
    });
  }
  const currentCategory = categories.find((c) => c.id === categoryId);
  const isBurgerCategory = currentCategory?.slug === 'burgers';
  const dirty =
    isNew ||
    name !== product.name ||
    description !== (product.description ?? '') ||
    (canPrice && price !== formatEgpMinor(product.priceMinor)) ||
    categoryId !== product.categoryId ||
    family !== product.family ||
    bestSeller !== product.bestSeller ||
    status !== (product.soldOut ? 'Sold out' : 'Available') ||
    combo !== product.isCombo ||
    imageKey !== product.imageKey ||
    selectedImage !== null ||
    imageBusy ||
    pending ||
    Object.keys(modifierState).length > 0 ||
    Object.keys(comboState).length > 0 ||
    Object.keys(recipeState).length > 0 ||
    !sameIngredientRemovals(removableIngredients, product.removableIngredients);
  useUnsavedShopDraft(dirty);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!imageKey || imageUrl || previewFailed) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ shopId: product.shopId, imageKey });
    void fetch(`/api/admin/catalog-image?${params}`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw new Error('image_preview_unavailable');
        return r.json() as Promise<{ publicUrl?: unknown }>;
      })
      .then((data) => {
        if (
          !controller.signal.aborted &&
          typeof data.publicUrl === 'string' &&
          /^https?:/.test(data.publicUrl)
        )
          setImageUrl(data.publicUrl);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [imageKey, imageUrl, previewFailed, product.shopId]);

  async function upload(file: File) {
    if (!onUploadImage || readOnly) return;
    setSelectedImage(file);
    setImageError(null);
    if (
      file.size === 0 ||
      file.size > 2 * 1024 * 1024 ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/avif'].includes(file.type)
    ) {
      setImageError('Choose a PNG, JPEG, WebP or AVIF image up to 2 MB.');
      return;
    }
    setImageBusy(true);
    try {
      const result = await onUploadImage(file);
      setPreviewFailed(false);
      setImageKey(result.imageKey);
      setImageUrl(result.publicUrl);
      setSelectedImage(null);
    } catch {
      setImageError('The photo could not be uploaded. Retry or remove it.');
    } finally {
      setImageBusy(false);
    }
  }
  async function remove() {
    if (readOnly || submitting.current || isNew || !onDelete) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      await onDelete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Delete could not be confirmed. Retry.');
      setConfirmDelete(false);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || submitting.current || selectedImage) return;
    setError(null);
    let next: CatalogProductDetail, advanced: ProductAdvancedDraft | undefined;
    try {
      if (!name.trim() || !categoryId) throw new Error('Enter a product name and category.');
      if (isBurgerCategory && family !== 'TUX' && family !== 'TUXIFY')
        throw new Error('Choose TUX Burger or TUXIFY.');
      if (!model) throw new Error('Recipe and extras have not loaded. Retry before publishing.');
      next = {
        ...product,
        name: name.trim(),
        description: description.trim() || null,
        priceMinor: canPrice ? parseEgpToMinor(price) : product.priceMinor,
        categoryId,
        family,
        bestSeller,
        active: true,
        soldOut: status === 'Sold out',
        isCombo: combo,
        imageKey,
      };
      advanced = buildProductAdvancedDraft({
        shopId: product.shopId,
        productId: product.id,
        model: combo ? model : { ...model, comboOptions: [] },
        modifierState,
        comboState: combo ? comboState : {},
        recipeState,
      });
      const definitions = parseIngredientRemovals(
        removableIngredients.map((entry) => ({ ...entry, label: entry.label.trim() })),
      );
      assertIngredientRemovalRecipeMapping(
        definitions,
        advanced.recipeLines.map((line) => line.inventoryItemId),
      );
      if (removalsEdited || definitions.length)
        next = { ...next, removableIngredients: definitions };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Invalid product';
      setError(
        message === 'invalid_price'
          ? 'Enter a valid EGP price with up to two decimals.'
          : message === 'invalid_recipe_quantity'
            ? 'Enter positive ingredient quantities with up to six decimals.'
            : message === 'invalid_modifier_max_quantity'
              ? 'Enter a positive whole number for extra limits.'
              : message,
      );
      return;
    }
    submitting.current = true;
    setPending(true);
    try {
      await onPublish({ product: next, advanced });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Publish failed. Your changes are still here.',
      );
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  return (
    <form className="admin-catalog-editor" onSubmit={(event) => void submit(event)}>
      <div className="admin-catalog-editor__content">
        <header className="admin-catalog-editor__heading">
          <h2>{isNew ? 'New product' : product.name}</h2>
          <p>{currentCategory?.name ?? 'Product details'}</p>
        </header>
        <section
          className="admin-catalog-editor__section admin-catalog-core"
          aria-label="Product details"
        >
          <div className="admin-catalog-photo">
            <span className="admin-catalog-photo__thumbnail">
              {imageUrl ? (
                <img
                  alt=""
                  src={imageUrl}
                  onError={() => {
                    setPreviewFailed(true);
                    setImageUrl(null);
                  }}
                />
              ) : (
                <ImagePlus size={27} aria-hidden="true" />
              )}
            </span>
            <div>
              <strong>Product photo</strong>
              <small>PNG, JPEG, WebP or AVIF · 2 MB</small>
              {onUploadImage && (
                <label className="admin-catalog-photo__choose admin-secondary-button">
                  {imageBusy ? 'Uploading…' : imageKey ? 'Change photo' : 'Add photo'}
                  <input
                    type="file"
                    aria-label="Choose product photo"
                    accept="image/png,image/jpeg,image/webp,image/avif"
                    disabled={readOnly}
                    onChange={(e) => {
                      const f = e.currentTarget.files?.[0];
                      if (f) void upload(f);
                      e.currentTarget.value = '';
                    }}
                  />
                </label>
              )}
              {(imageKey || selectedImage) && (
                <button
                  type="button"
                  className="admin-catalog-text-button"
                  disabled={readOnly}
                  onClick={() => {
                    setImageKey(null);
                    setImageUrl(null);
                    setSelectedImage(null);
                    setImageError(null);
                  }}
                >
                  Remove photo
                </button>
              )}
            </div>
          </div>
          {imageError ? (
            <div role="alert" className="admin-inline-error">
              {imageError}
              {selectedImage ? (
                <button
                  type="button"
                  className="admin-secondary-button"
                  disabled={readOnly}
                  onClick={() => void upload(selectedImage)}
                >
                  Retry photo
                </button>
              ) : null}
            </div>
          ) : null}
          <label className="admin-field">
            <span>Name</span>
            <input
              name="name"
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              required
              maxLength={160}
              disabled={readOnly}
            />
          </label>
          <div className="admin-catalog-fields-two">
            <label
              className="admin-field"
              data-catalog-price-readonly={priceReadOnly ? 'true' : 'false'}
            >
              <span>Price (EGP)</span>
              <input
                name="price"
                inputMode="decimal"
                value={price}
                placeholder="0.00"
                onChange={(e) => setPrice(e.currentTarget.value)}
                required
                disabled={priceReadOnly}
              />
            </label>
            <label className="admin-field">
              <span>Product category</span>
              <select
                value={categoryId}
                disabled={readOnly || categories.length === 0}
                onChange={(e) => {
                  const next = e.currentTarget.value;
                  setCategoryId(next);
                  setFamily(
                    categories.find((c) => c.id === next)?.slug === 'burgers'
                      ? family === 'TUX' || family === 'TUXIFY'
                        ? family
                        : 'TUX'
                      : null,
                  );
                }}
              >
                {categories
                  .filter((c) => c.active || c.id === categoryId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {isBurgerCategory ? (
            <label className="admin-field">
              <span>Burger family</span>
              <select
                aria-label="Burger family"
                value={family ?? ''}
                disabled={readOnly}
                required
                onChange={(e) => setFamily(e.currentTarget.value)}
              >
                {family !== 'TUX' && family !== 'TUXIFY' ? (
                  <option value={family ?? ''}>Choose burger family</option>
                ) : null}
                <option value="TUX">TUX Burger</option>
                <option value="TUXIFY">TUXIFY</option>
              </select>
            </label>
          ) : null}
          <label className="admin-field">
            <span>
              Description <small>(optional)</small>
            </span>
            <textarea
              name="description"
              rows={2}
              maxLength={600}
              value={description}
              onChange={(e) => setDescription(e.currentTarget.value)}
              disabled={readOnly}
            />
          </label>
          <div className="admin-catalog-fields-two">
            <label className="admin-field">
              <span>Availability</span>
              <select
                value={status}
                disabled={readOnly}
                onChange={(e) => setStatus(e.currentTarget.value)}
              >
                {['Available', 'Sold out'].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="admin-catalog-choice">
              <input
                type="checkbox"
                checked={bestSeller}
                disabled={readOnly}
                onChange={(e) => setBestSeller(e.currentTarget.checked)}
              />
              Best seller
            </label>
          </div>
        </section>
        <section className="admin-catalog-editor__section" aria-label="Recipe">
          <div className="admin-catalog-section-title">
            <h3>Recipe</h3>
            <span>Inventory</span>
          </div>
          {model ? (
            <ProductInventoryUsage
              inventoryItems={model.inventoryItems}
              quantities={recipeState}
              readOnly={readOnly}
              onQuantityChange={(id, value) =>
                setRecipeState((previous) => ({ ...previous, [id]: value }))
              }
            />
          ) : (
            <div className="admin-field__help" role="status">
              {advancedLoadError ? 'Ingredients could not be loaded.' : 'Loading ingredients…'}
              {advancedLoadError && onRequestAdvanced ? (
                <button
                  className="admin-secondary-button"
                  type="button"
                  onClick={() => void onRequestAdvanced()}
                >
                  Retry
                </button>
              ) : null}
            </div>
          )}
        </section>
        {model && (
          <section className="admin-catalog-editor__section" aria-label="Removable ingredients">
            <div className="admin-catalog-section-title">
              <h3>Removable ingredients</h3>
            </div>
            <p className="admin-field__help">
              Choose ingredients customers may request without.{' '}
              {recipeDraftInvalid
                ? 'Finish the recipe quantities before changing removable ingredients.'
                : recipeOptions.length
                  ? 'Select directly from this product’s recipe. Removed ingredients will not deduct stock.'
                  : hasMappedRemoval
                    ? 'Restore the recipe ingredient or remove the outdated selection before publishing.'
                    : 'No recipe is configured: these are kitchen instructions only, with no stock adjustment.'}
            </p>
            {removableIngredients.map((entry) => {
              const mappedItem = recipeOptions.find(
                (item) => item.inventoryItemId === entry.inventoryItemId,
              );
              const missingMapping = entry.inventoryItemId !== null && !mappedItem;
              return (
                <div className="admin-removal-row" key={entry.id}>
                  {recipeOptions.length > 0 ? (
                    <label className="admin-field admin-removal-field">
                      Base recipe ingredient
                      <select
                        aria-label="Base recipe ingredient"
                        value={entry.inventoryItemId ?? ''}
                        disabled={readOnly || recipeDraftInvalid}
                        onChange={(event) => chooseRecipeRemoval(event.target.value, entry.id)}
                      >
                        <option value="" disabled>
                          Choose recipe ingredient
                        </option>
                        {missingMapping && (
                          <option value={entry.inventoryItemId!} disabled>
                            {entry.label} (no longer in recipe)
                          </option>
                        )}
                        {recipeOptions.map((item) => (
                          <option
                            key={item.inventoryItemId}
                            value={item.inventoryItemId}
                            disabled={
                              item.inventoryItemId !== entry.inventoryItemId &&
                              recipeChoiceBlocked(item, removableIngredients, entry.id)
                            }
                          >
                            {item.name}
                          </option>
                        ))}
                      </select>
                      {entry.label && mappedItem?.name.trim() !== entry.label && (
                        <small className="admin-field__help">Customer sees: {entry.label}</small>
                      )}
                      {entry.inventoryItemId === null && (
                        <small className="admin-field__help">
                          Link this kitchen instruction to a recipe ingredient before publishing.
                        </small>
                      )}
                    </label>
                  ) : entry.inventoryItemId === null && !recipeDraftInvalid ? (
                    <label className="admin-field admin-removal-field">
                      Ingredient name
                      <input
                        aria-label="Ingredient name"
                        maxLength={80}
                        placeholder="Ingredient name"
                        value={entry.label}
                        disabled={readOnly}
                        onChange={(event) => updateRemoval(entry.id, { label: event.target.value })}
                      />
                    </label>
                  ) : (
                    <div className="admin-removal-field">{entry.label}</div>
                  )}
                  {missingMapping && !recipeDraftInvalid && (
                    <small className="admin-field__help">
                      This ingredient is no longer in the recipe.
                    </small>
                  )}
                  <button
                    type="button"
                    className="admin-secondary-button"
                    disabled={readOnly}
                    aria-label={`Remove ingredient ${entry.label}`}
                    onClick={() => {
                      setRemovalsEdited(true);
                      setRemovableIngredients((current) =>
                        current.filter((item) => item.id !== entry.id),
                      );
                    }}
                  >
                    Remove
                  </button>
                </div>
              );
            })}
            {recipeOptions.length > 0 &&
              availableRecipeOptions.length > 0 &&
              removableIngredients.length < 12 && (
                <label className="admin-field">
                  Add removable recipe ingredient
                  <select
                    aria-label="Add removable recipe ingredient"
                    value=""
                    disabled={readOnly || recipeDraftInvalid}
                    onChange={(event) => chooseRecipeRemoval(event.target.value)}
                  >
                    <option value="">Choose ingredient</option>
                    {availableRecipeOptions.map((item) => (
                      <option key={item.inventoryItemId} value={item.inventoryItemId}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            {allowKitchenOnly && (
              <button
                type="button"
                className="admin-secondary-button"
                disabled={readOnly || removableIngredients.length >= 12}
                onClick={() => {
                  setRemovalsEdited(true);
                  setRemovableIngredients((current) => [
                    ...current,
                    { id: crypto.randomUUID(), label: '', inventoryItemId: null },
                  ]);
                }}
              >
                Add removable ingredient
              </button>
            )}
          </section>
        )}
        <section className="admin-catalog-editor__section" aria-label="Extras">
          <div className="admin-catalog-section-title">
            <h3>Extras</h3>
            <span>Optional</span>
          </div>
          {model?.modifiers.length ? (
            model.modifiers.map((m) => {
              const current = modifierState[m.id] ?? {
                linked: m.linked,
                maxQuantity: m.maxQuantity === null ? '' : String(m.maxQuantity),
              };
              return (
                <div key={m.id} className="admin-catalog-extra-choice">
                  <label className="admin-catalog-choice">
                    <span>{m.name}</span>
                    <input
                      type="checkbox"
                      checked={current.linked}
                      disabled={readOnly || (!m.active && !current.linked)}
                      onChange={(e) => {
                        const linked = e.currentTarget.checked;
                        setModifierState((previous) => ({
                          ...previous,
                          [m.id]: { ...(previous[m.id] ?? current), linked },
                        }));
                      }}
                    />
                  </label>
                  {current.linked ? (
                    <label className="admin-field admin-catalog-extra-limit">
                      <span>Max quantity (optional)</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={current.maxQuantity}
                        placeholder="No limit"
                        disabled={readOnly || !m.active}
                        onChange={(e) => {
                          const maxQuantity = e.currentTarget.value;
                          setModifierState((previous) => ({
                            ...previous,
                            [m.id]: { ...(previous[m.id] ?? current), maxQuantity },
                          }));
                        }}
                      />
                    </label>
                  ) : null}
                </div>
              );
            })
          ) : (
            <p className="admin-field__help">No extras yet.</p>
          )}
        </section>
        <section className="admin-catalog-editor__section">
          <label className="admin-catalog-choice">
            <strong>Combo product</strong>
            <input
              type="checkbox"
              checked={combo}
              disabled={readOnly}
              onChange={(e) => setCombo(e.currentTarget.checked)}
            />
          </label>
          {combo && (
            <div className="admin-catalog-combo">
              <h3>Combo Options</h3>
              {model?.comboOptions.map((o) => (
                <label key={o.productId} className="admin-catalog-choice">
                  <span>{o.name}</span>
                  <input
                    type="checkbox"
                    checked={comboState[o.productId] ?? o.selected}
                    disabled={readOnly || (!o.active && !o.selected)}
                    onChange={(e) => {
                      const selected = e.currentTarget.checked;
                      setComboState((previous) => ({
                        ...previous,
                        [o.productId]: selected,
                      }));
                    }}
                  />
                </label>
              ))}
            </div>
          )}
        </section>
        {!isNew && canEdit && onDelete ? (
          <button
            type="button"
            className="admin-secondary-button admin-catalog-delete"
            disabled={readOnly}
            onClick={() => setConfirmDelete(true)}
          >
            Delete product
          </button>
        ) : null}
        {error ? (
          <p role="alert" className="admin-inline-error">
            {error}
          </p>
        ) : null}
      </div>
      <footer className="admin-catalog-editor__actions">
        {onCancel ? (
          <button
            className="admin-secondary-button"
            type="button"
            disabled={busy || pending || imageBusy}
            onClick={onCancel}
          >
            Cancel
          </button>
        ) : null}
        <button
          className="admin-primary-button"
          type="submit"
          disabled={readOnly || selectedImage !== null || !model}
        >
          {busy || pending ? 'Publishing…' : 'Publish'}
        </button>
      </footer>
      {confirmDelete ? (
        <ConfirmationDialog
          open={confirmDelete}
          title={`Delete ${product.name}?`}
          description={`Remove this product from the live catalog, Menu and Operations. Previous sales and recipes stay unchanged.${dirty ? ' Unsaved edits in this tab will be discarded.' : ''}`}
          confirmLabel="Delete product"
          destructive
          pending={pending || busy}
          onConfirm={remove}
          onOpenChange={(open) => {
            if (!pending) setConfirmDelete(open);
          }}
        />
      ) : null}
    </form>
  );
}
