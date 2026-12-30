import { useEffect, useRef, useState } from 'react';
import { type MenuExtraOption, type SupabaseProduct, useMenu } from '@/context/MenuContext';
import { type CartExtra, type CartItem, type CartProduct, useCart } from '@/context/CartContext';
import {
  menuExtraMaximum,
  menuUnitPrice,
  resolveMenuExtraSelections,
  resolveMenuIngredientRemovals,
  savedExtraQuantity,
} from '@/context/menuProjection';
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
    id: `${product.id}__extras__${extras.map((e) => `${e.id}:${savedExtraQuantity(e)}`).join('__')}${removedIngredients.length ? '__without__' + removedIngredients.map((e) => e.id).join('__') : ''}`,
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
  const [extraSelections, setExtraSelections] = useState<
    readonly { id: string; quantity: number }[]
  >(
    initialItem?.extras?.map((extra) => ({ id: extra.id, quantity: savedExtraQuantity(extra) })) ??
      [],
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
  const selectedExtras = resolveMenuExtraSelections(extras, extraSelections);
  const extraUnavailable = selectedExtras === null;
  const quantityOf = (id: string) =>
    extraSelections.find((extra) => extra.id === id)?.quantity ?? 0;
  function adjustExtra(extra: MenuExtraOption, delta: number) {
    setExtraSelections((current) => {
      const old = current.find((entry) => entry.id === extra.id)?.quantity ?? 0;
      const next = Math.max(0, old + delta);
      if (next > menuExtraMaximum(extra) && next >= old) return current;
      const updated = current.filter((entry) => entry.id !== extra.id);
      if (next > 0) updated.push({ id: extra.id, quantity: next });
      // Allow reductions of invalid stale selections, but never expand an already invalid selection.
      if (delta > 0 && resolveMenuExtraSelections(extras, updated) === null) return current;
      return updated;
    });
  }
  const validRemovals = resolveMenuIngredientRemovals(ingredients, removed);
  const removalUnavailable = validRemovals === null;
  const unitPrice = menuUnitPrice(product.price, selectedExtras ?? [], quantity);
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
    if (
      busy.current ||
      unavailable ||
      selectedExtras === null ||
      validRemovals === null ||
      unitPrice === null
    )
      return;
    const choice: ProductCustomization = {
      extras: [...selectedExtras]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(({ id, name, price, quantity }) => ({ id, name, price, quantity })),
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
    setExtraSelections(
      extraSelections
        .filter((entry) => resolveMenuExtraSelections(extras, [entry]) !== null)
        .slice(0, 20),
    );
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
                  const count = quantityOf(extra.id);
                  const maximum = menuExtraMaximum(extra);
                  return (
                    <div
                      className={`mod-option extra-quantity-option${count ? ' selected' : ''}`}
                      key={extra.id}
                    >
                      {standalone ? (
                        <span className="extra-photo">
                          <ProductPhoto product={standalone} />
                        </span>
                      ) : (
                        <span className="extra-photo" />
                      )}
                      <span className="extra-quantity-copy">
                        <span>{extra.name}</span>
                        <small>+{menuMoney(extra.price)} each</small>
                      </span>
                      <div
                        className="stepper extra-quantity-stepper"
                        role="group"
                        aria-label={`${extra.name} quantity`}
                      >
                        <button
                          type="button"
                          aria-label={`Decrease ${extra.name} quantity`}
                          disabled={saving || count === 0}
                          onClick={() => adjustExtra(extra, -1)}
                        >
                          <Minus size={16} />
                        </button>
                        <span aria-live="polite">{count}</span>
                        <button
                          type="button"
                          aria-label={`Increase ${extra.name} quantity`}
                          disabled={
                            saving ||
                            count >= maximum ||
                            resolveMenuExtraSelections(extras, [
                              ...extraSelections.filter((entry) => entry.id !== extra.id),
                              { id: extra.id, quantity: count + 1 },
                            ]) === null
                          }
                          onClick={() => adjustExtra(extra, 1)}
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            ))}
          </>
        )}
        {extraUnavailable && (
          <p role="alert" className="ingredient-without">
            Extra choices changed. Review extra quantities.{' '}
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
      {unitPrice === null && (
        <p role="alert" className="ingredient-without">
          Price unavailable. Reduce quantities or choose another product.
        </p>
      )}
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
          disabled={
            saving || unavailable || removalUnavailable || extraUnavailable || unitPrice === null
          }
          onClick={() => void save()}
        >
          {saving
            ? editing
              ? 'Updating…'
              : 'Adding…'
            : `${editing ? 'Update product' : 'Add'} · ${extraUnavailable || unitPrice === null ? 'Price unavailable' : menuMoney(unitPrice * quantity)}`}
        </button>
      </div>
    </dialog>
  );
}
