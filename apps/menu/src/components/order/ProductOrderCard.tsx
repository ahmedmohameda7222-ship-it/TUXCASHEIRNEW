import { useEffect, useRef, useState } from 'react';
import { type MenuExtraOption, type SupabaseProduct, useMenu } from '@/context/MenuContext';
import { type CartExtra, type CartItem, type CartProduct, useCart } from '@/context/CartContext';
import { resolveMenuIngredientRemovals } from '@/context/menuProjection';
import { Plus, Minus, ImageOff, X } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { approvedPhotoFor, approvedPhotoSourcesFor } from '@/lib/approved-photos';
import { menuMoney } from '@/lib/menu-presentation';

export function ProductPhoto({
  product,
  eager = false,
  className,
}: {
  product: SupabaseProduct;
  eager?: boolean;
  className?: string;
}) {
  const sources = approvedPhotoSourcesFor(product);
  const src = sources?.jpeg;
  const [failedSrc, setFailedSrc] = useState<string>();
  const [failedWebp, setFailedWebp] = useState<string>();
  const webp = sources?.webp === failedWebp ? undefined : sources?.webp;
  if (!src || failedSrc === src)
    return (
      <span className="photo-alt">
        <ImageOff aria-hidden="true" />
        <span>Image unavailable</span>
      </span>
    );
  const image = (
    <img
      src={src}
      alt={product.name}
      className={className}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      onError={(event) => {
        if (
          webp &&
          (!event.currentTarget.currentSrc ||
            event.currentTarget.currentSrc === new URL(webp, document.baseURI).href)
        ) {
          setFailedWebp(webp);
        } else {
          setFailedSrc(src);
        }
      }}
    />
  );
  return webp ? (
    <picture className="product-photo-sources">
      <source type="image/webp" srcSet={webp} />
      {image}
    </picture>
  ) : (
    image
  );
}

/** A bag thumbnail is decorative: the adjacent name identifies the exact product. */
export function CartLinePhoto({ product }: { product?: SupabaseProduct }) {
  return (
    <span className="bag-line-photo" aria-hidden="true">
      {product ? <ProductPhoto product={product} eager /> : <ImageOff />}
    </span>
  );
}

interface ProductOrderCardProps {
  product: SupabaseProduct;
  extras?: readonly MenuExtraOption[];
  categoryUnavailable?: boolean;
  elementId?: string;
  isTargeted?: boolean;
  featured?: boolean;
  bestSeller?: boolean;
  tabIndex?: number;
}
const groups = [
  { title: 'Meat & cheese', match: /patty|bacon|cheese/i },
  { title: 'Toppings & bread', match: /mushroom|onion|jalapeno|pickle|bun/i },
  { title: 'Sauces', match: /sauce|ranch|ketchup|^cup\s+(?:bbq|sweet\s+chili)$/i },
];
function groupedExtras(extras: readonly MenuExtraOption[]) {
  const seen = new Set<string>();
  const result = groups.map((group) => {
    const items = extras.filter((extra) => !seen.has(extra.id) && group.match.test(extra.name));
    items.forEach((item) => seen.add(item.id));
    return { title: group.title, items };
  });
  result.push({ title: 'Other extras', items: extras.filter((extra) => !seen.has(extra.id)) });
  return result.filter((group) => group.items.length > 0);
}

export function ProductOrderCard({
  product,
  extras = [],
  categoryUnavailable = false,
  elementId,
  isTargeted = false,
  featured = false,
  bestSeller = false,
  tabIndex,
}: ProductOrderCardProps) {
  const [open, setOpen] = useState(false);
  const unavailable = categoryUnavailable || !product.is_active || product.price_minor <= 0;
  function show() {
    if (!unavailable) setOpen(true);
  }
  return (
    <>
      <button
        id={elementId}
        data-product={product.id}
        className={`product${unavailable ? ' unavailable' : ''}${isTargeted ? ' targeted' : ''}`}
        type="button"
        tabIndex={tabIndex}
        disabled={unavailable}
        onClick={show}
        aria-label={`${product.name}, ${unavailable ? 'Unavailable' : menuMoney(product.price)}`}
      >
        <div className="food-image">
          <ProductPhoto product={product} eager={featured} />
          {bestSeller && !unavailable && <span className="best-badge">Best seller</span>}
        </div>
        <div className="product-info">
          <div>
            <h3>{product.name}</h3>
            {!featured && product.description && (
              <p className="product-desc">{product.description}</p>
            )}
          </div>
          <div className="price-row">
            <span className="price">{unavailable ? 'Unavailable' : menuMoney(product.price)}</span>
            {!unavailable && (
              <span className="plus" aria-hidden="true">
                <Plus size={19} />
              </span>
            )}
          </div>
        </div>
      </button>
      {open && (
        <ProductCustomizationDialog
          product={product}
          extras={extras}
          categoryUnavailable={categoryUnavailable}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

type Ingredient = { id: string; label: string };
export type ProductCustomization = {
  extras: CartExtra[];
  removedIngredients: Ingredient[];
  quantity: number;
  unitPrice: number;
};

export function customizedCartProduct(
  product: SupabaseProduct,
  choice: ProductCustomization,
): CartProduct {
  const { extras, removedIngredients, unitPrice } = choice;
  if (!extras.length && !removedIngredients.length)
    return { ...product, image_url: approvedPhotoFor(product) };
  return {
    ...product,
    id: `${product.id}__extras__${extras.map((e) => e.id).join('__')}${removedIngredients.length ? '__without__' + removedIngredients.map((e) => e.id).join('__') : ''}`,
    ...(removedIngredients.length ? { removedIngredients } : {}),
    baseProductId: product.id,
    baseProductName: product.name,
    price: unitPrice,
    extras,
    image_url: approvedPhotoFor(product),
  };
}

export function ProductCustomizationDialog({
  product,
  extras = [],
  categoryUnavailable = false,
  initialItem,
  onClose,
  onUpdate,
}: {
  product: SupabaseProduct;
  extras?: readonly MenuExtraOption[];
  categoryUnavailable?: boolean;
  initialItem?: CartItem;
  onClose: () => void;
  onUpdate?: (choice: ProductCustomization) => Promise<void>;
}) {
  const { addToCart } = useCart();
  const { products } = useMenu();
  const { toast } = useToast();
  const editing = initialItem !== undefined;
  const [quantity, setQuantity] = useState(initialItem?.quantity ?? 1);
  const [selectedIds, setSelectedIds] = useState<string[]>(
    initialItem?.extras?.map((extra) => extra.id) ?? [],
  );
  const [removed, setRemoved] = useState<Ingredient[]>([
    ...(initialItem?.removedIngredients ?? []),
  ]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const unavailable = categoryUnavailable || !product.is_active || product.price_minor <= 0;
  const ingredients = product.removableIngredients ?? [];
  const selectedExtras = extras.filter((extra) => selectedIds.includes(extra.id));
  const extraUnavailable = selectedIds.length !== selectedExtras.length;
  const validRemovals = resolveMenuIngredientRemovals(ingredients, removed);
  const removalUnavailable = validRemovals === null;
  const unitPrice = product.price + selectedExtras.reduce((sum, extra) => sum + extra.price, 0);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.documentElement.style.overflow;
    dialog.showModal();
    // The underlying bag already owns the scroll lock when editing.
    if (!editing) document.documentElement.style.overflow = 'hidden';
    return () => {
      if (dialog.open) dialog.close();
      if (!editing) document.documentElement.style.overflow = previousOverflow;
      previousFocus?.focus({ preventScroll: true });
    };
  }, [editing]);
  async function save() {
    if (busy.current || unavailable || extraUnavailable || validRemovals === null) return;
    const choice: ProductCustomization = {
      extras: [...selectedExtras]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(({ id, name, price }) => ({ id, name, price })),
      removedIngredients: [...validRemovals].sort((a, b) => a.id.localeCompare(b.id)),
      quantity,
      unitPrice,
    };
    if (editing) {
      if (!onUpdate) return;
      busy.current = true;
      setSaving(true);
      setError(null);
      try {
        await onUpdate(choice);
        onClose();
        toast({ title: 'Product updated', duration: 1500 });
      } catch (reason) {
        setError(
          reason instanceof Error ? reason.message : 'Could not update this product. Try again.',
        );
      } finally {
        busy.current = false;
        setSaving(false);
      }
    } else {
      busy.current = true;
      setSaving(true);
      setError(null);
      try {
        const durable = await addToCart(customizedCartProduct(product, choice), quantity);
        onClose();
        toast({
          title: durable ? 'Added to your bag' : 'Added for browsing only. Bag could not be saved.',
          duration: 1500,
        });
      } catch (reason) {
        setError(
          reason instanceof Error ? reason.message : 'Could not add this product. Try again.',
        );
      } finally {
        busy.current = false;
        setSaving(false);
      }
    }
  }
  function discardUnavailableChoices() {
    setSelectedIds(selectedExtras.map((extra) => extra.id));
    setRemoved(
      ingredients
        .filter((entry) => removed.some((old) => old.id === entry.id && old.label === entry.label))
        .slice(0, 12),
    );
  }
  const close = () => {
    if (!busy.current) onClose();
  };
  return (
    <dialog
      ref={dialogRef}
      className={`product-dialog menu-dialog${editing ? ' product-edit-dialog' : ''}`}
      aria-label={editing ? `Edit ${product.name}` : product.name}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="menu-modal-head">
        <h2>{editing ? `Edit ${product.name}` : product.name}</h2>
        <button
          className="icon"
          type="button"
          aria-label="Close dialog"
          disabled={saving}
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="menu-modal-body">
        <div className="product-picture">
          <ProductPhoto product={product} eager />
        </div>
        <p>{product.description}</p>
        <div className="price">{menuMoney(product.price)}</div>
        {!!product.removableIngredients?.length && (
          <section className="extras-group ingredient-removals" aria-label="Without ingredients">
            <h3>
              Remove ingredients <span className="tiny">· Optional</span>
            </h3>
            {product.removableIngredients.map((entry) => (
              <label
                key={entry.id}
                className={`mod-option ingredient-removal${removed.some((old) => old.id === entry.id && old.label === entry.label) ? ' selected' : ''}`}
              >
                {removed.some((old) => old.id === entry.id && old.label === entry.label) ? (
                  <Plus size={18} aria-hidden="true" />
                ) : (
                  <Minus size={18} aria-hidden="true" />
                )}
                <span>Without {entry.label}</span>
                <input
                  type="checkbox"
                  checked={removed.some((old) => old.id === entry.id && old.label === entry.label)}
                  disabled={saving}
                  onChange={() =>
                    setRemoved((current) =>
                      current.some((old) => old.id === entry.id && old.label === entry.label)
                        ? current.filter((old) => old.id !== entry.id)
                        : [...current.filter((old) => old.id !== entry.id), entry],
                    )
                  }
                />
              </label>
            ))}
          </section>
        )}
        {extras.length > 0 && (
          <>
            <h3>
              Extras <span className="tiny">· Optional</span>
            </h3>
            {groupedExtras(extras).map((group) => (
              <section key={group.title} className="extras-group">
                <h4>{group.title}</h4>
                {group.items.map((extra) => {
                  const standalone = products.find((item) => item.id === extra.id);
                  const checked = selectedIds.includes(extra.id);
                  return (
                    <label className={`mod-option${checked ? ' selected' : ''}`} key={extra.id}>
                      {standalone ? (
                        <span className="extra-photo">
                          <ProductPhoto product={standalone} />
                        </span>
                      ) : (
                        <span className="extra-photo" />
                      )}
                      <span>{extra.name}</span>
                      <b>+{menuMoney(extra.price)}</b>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={saving}
                        onChange={() =>
                          setSelectedIds((current) =>
                            checked
                              ? current.filter((id) => id !== extra.id)
                              : [...current, extra.id],
                          )
                        }
                      />
                    </label>
                  );
                })}
              </section>
            ))}
          </>
        )}
        {extraUnavailable && (
          <p role="alert" className="ingredient-without">
            Extra choices changed.{' '}
            {editing
              ? 'Remove unavailable choices before updating.'
              : 'Close and reopen this product to review.'}
          </p>
        )}
        {removalUnavailable && (
          <p role="alert" className="ingredient-without">
            Ingredient choices changed.{' '}
            {editing
              ? 'Remove unavailable choices before updating.'
              : 'Close and reopen this product to review.'}
          </p>
        )}
        {editing && (extraUnavailable || removalUnavailable) && (
          <button
            type="button"
            className="outline"
            disabled={saving}
            onClick={discardUnavailableChoices}
          >
            Remove unavailable choices
          </button>
        )}
        {editing && unavailable && (
          <p role="alert" className="ingredient-without">
            This product is no longer available. Close the editor to remove it.
          </p>
        )}
        {product.is_combo && <p className="note">Choose the included drink when you check out.</p>}
      </div>
      {error && (
        <p role="alert" className="product-edit-error ingredient-without">
          {error}
        </p>
      )}
      <div className="menu-modal-foot">
        <div className="stepper">
          <button
            type="button"
            aria-label="Decrease quantity"
            disabled={saving || quantity <= 1}
            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
          >
            <Minus size={18} />
          </button>
          <span>{quantity}</span>
          <button
            type="button"
            aria-label="Increase quantity"
            disabled={saving || quantity >= 100}
            onClick={() => setQuantity((q) => Math.min(100, q + 1))}
          >
            <Plus size={18} />
          </button>
        </div>
        <button
          type="button"
          className="primary"
          disabled={saving || unavailable || removalUnavailable || extraUnavailable}
          onClick={() => void save()}
        >
          {saving
            ? editing
              ? 'Updating…'
              : 'Adding…'
            : `${editing ? 'Update product' : 'Add'} · ${menuMoney(unitPrice * quantity)}`}
        </button>
      </div>
    </dialog>
  );
}
