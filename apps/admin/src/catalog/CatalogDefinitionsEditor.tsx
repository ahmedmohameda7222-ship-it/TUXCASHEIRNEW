import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CatalogCategorySummary, CatalogDirectPatch } from '@tux/admin-contracts';
import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import { formatEgpMinor, parseEgpToMinor } from './ProductEditor';

export type CatalogModifierDefinition = {
  id: string;
  shopId: string;
  name: string;
  priceMinor: number;
  active: boolean;
  sortOrder: number;
};
export function CatalogDefinitionsEditor({
  collection,
  definition,
  isNew,
  canEdit,
  busy,
  onPublish,
  onCancel,
  onDirtyChange,
}: {
  collection: 'categories' | 'modifiers';
  definition: CatalogCategorySummary | CatalogModifierDefinition;
  isNew: boolean;
  canEdit: boolean;
  busy: boolean;
  onPublish(patch: CatalogDirectPatch): Promise<void>;
  onCancel(): void;
  onDirtyChange?(dirty: boolean): void;
}) {
  const [name, setName] = useState(definition.name),
    [description, setDescription] = useState(
      'description' in definition ? (definition.description ?? '') : '',
    ),
    [price, setPrice] = useState(
      'priceMinor' in definition ? (isNew ? '' : formatEgpMinor(definition.priceMinor)) : '',
    ),
    [confirmDelete, setConfirmDelete] = useState(false),
    [error, setError] = useState<string | null>(null),
    [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const dirty =
    isNew ||
    pending ||
    name !== definition.name ||
    ('description' in definition && description !== (definition.description ?? '')) ||
    ('priceMinor' in definition && price !== formatEgpMinor(definition.priceMinor));
  useUnsavedShopDraft(dirty);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);
  const readOnly = !canEdit || busy || pending;
  const label = collection === 'categories' ? 'category' : 'extra';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || submitting.current) return;
    setError(null);
    if (!name.trim()) {
      setError('Enter a name.');
      return;
    }
    submitting.current = true;
    setPending(true);
    try {
      const patch: CatalogDirectPatch =
        collection === 'categories' && 'description' in definition
          ? {
              kind: 'category',
              create: isNew,
              definition: {
                ...definition,
                name: name.trim(),
                description: description.trim() || null,
                active: true,
              },
            }
          : {
              kind: 'modifier',
              create: isNew,
              definition: {
                id: definition.id,
                shopId: definition.shopId,
                name: name.trim(),
                sortOrder: definition.sortOrder,
                active: true,
                priceMinor: parseEgpToMinor(price),
              },
            };
      await onPublish(patch);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message === 'invalid_price'
          ? 'Enter an EGP price with up to two decimals.'
          : cause instanceof Error
            ? cause.message
            : 'Publish failed. Your edits are still here.',
      );
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  async function remove() {
    if (readOnly || submitting.current || isNew) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      await onPublish({
        kind: 'delete',
        entity: collection === 'categories' ? 'category' : 'modifier',
        id: definition.id,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Delete could not be confirmed. Retry.');
      setConfirmDelete(false);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  return (
    <form className="admin-catalog-editor" onSubmit={(e) => void submit(e)}>
      <div className="admin-catalog-editor__content">
        <header className="admin-catalog-editor__heading">
          <h2>{isNew ? `New ${label}` : definition.name}</h2>
          <p>{collection === 'categories' ? 'Menu category' : 'Extra or add-on'}</p>
        </header>
        <section className="admin-catalog-editor__section admin-catalog-core">
          <label className="admin-field">
            <span>{collection === 'categories' ? 'Category name' : 'Extra name'}</span>
            <input
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
              maxLength={160}
              required
              disabled={readOnly}
            />
          </label>
          {collection === 'categories' ? (
            <label className="admin-field">
              <span>
                Description <small>(optional)</small>
              </span>
              <textarea
                rows={2}
                maxLength={600}
                value={description}
                onChange={(e) => setDescription(e.currentTarget.value)}
                disabled={readOnly}
              />
            </label>
          ) : (
            <label className="admin-field">
              <span>Price (EGP)</span>
              <input
                value={price}
                placeholder="0.00"
                inputMode="decimal"
                onChange={(e) => setPrice(e.currentTarget.value)}
                required
                disabled={readOnly}
              />
            </label>
          )}
        </section>
        {error ? (
          <p className="admin-inline-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <footer className="admin-catalog-editor__actions">
        {!isNew && canEdit ? (
          <button
            type="button"
            className="admin-destructive-button"
            disabled={readOnly}
            onClick={() => setConfirmDelete(true)}
          >
            Delete {label}
          </button>
        ) : null}
        <button
          type="button"
          className="admin-secondary-button"
          onClick={onCancel}
          disabled={pending || busy}
        >
          Cancel
        </button>
        <button type="submit" className="admin-primary-button" disabled={readOnly}>
          {pending || busy ? 'Publishing…' : 'Publish'}
        </button>
      </footer>
      {confirmDelete ? (
        <ConfirmationDialog
          open={confirmDelete}
          title={`Delete ${definition.name}?`}
          description={`Remove this ${label} from the live catalog. Previous sales and published history stay unchanged.${dirty ? ' Unsaved edits in this tab will be discarded.' : ''}`}
          confirmLabel={`Delete ${label}`}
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
