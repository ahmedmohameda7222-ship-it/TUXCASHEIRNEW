import { useEffect, useRef, useState } from 'react';
import { type MenuExtraOption, type SupabaseProduct, useMenu } from '@/context/MenuContext';
import { type CartExtra, useCart } from '@/context/CartContext';
import { Plus, Minus, ImageOff, X } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { approvedPhotoFor } from '@/lib/approved-photos';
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
  const src = approvedPhotoFor(product);
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!src || failedSrc === src)
    return (
      <span className="photo-alt">
        <ImageOff aria-hidden="true" />
        <span>Image unavailable</span>
      </span>
    );
  return (
    <img
      src={src}
      alt={product.name}
      className={className}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      onError={() => setFailedSrc(src)}
    />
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
  const { addToCart } = useCart();
  const { products } = useMenu();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const unavailable = categoryUnavailable || !product.is_active || product.price_minor <= 0;
  const selectedExtras = extras.filter((extra) => selectedIds.includes(extra.id));
  const extraUnavailable = selectedIds.some((id) => !extras.some((extra) => extra.id === id));
  const removalUnavailable = removedIds.some(
    (id) => !product.removableIngredients?.some((entry) => entry.id === id),
  );
  const unitPrice = product.price + selectedExtras.reduce((sum, extra) => sum + extra.price, 0);
  useEffect(() => {
    if (!open || !dialogRef.current) return;
    const dialog = dialogRef.current;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.documentElement.style.overflow;
    dialog.showModal();
    document.documentElement.style.overflow = 'hidden';
    return () => {
      if (dialog.open) dialog.close();
      document.documentElement.style.overflow = previousOverflow;
      previousFocus?.focus({ preventScroll: true });
    };
  }, [open]);
  function show() {
    if (unavailable) return;
    setQuantity(1);
    setSelectedIds([]);
    setRemovedIds([]);
    setOpen(true);
  }
  function add() {
    if (unavailable || extraUnavailable) return;
    const cartExtras: CartExtra[] = [...selectedExtras]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ id, name, price }) => ({ id, name, price }));
    const removedIngredients = (product.removableIngredients ?? [])
      .filter((entry) => removedIds.includes(entry.id))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (removedIngredients.length !== removedIds.length) return;
    if (cartExtras.length || removedIngredients.length) {
      addToCart(
        {
          ...product,
          id: `${product.id}__extras__${cartExtras.map((e) => e.id).join('__')}${removedIngredients.length ? '__without__' + removedIngredients.map((e) => e.id).join('__') : ''}`,
          ...(removedIngredients.length ? { removedIngredients } : {}),
          baseProductId: product.id,
          baseProductName: product.name,
          price: unitPrice,
          extras: cartExtras,
          image_url: approvedPhotoFor(product),
        },
        quantity,
      );
    } else addToCart({ ...product, image_url: approvedPhotoFor(product) }, quantity);
    setOpen(false);
    toast({ title: 'Added to your bag', duration: 1500 });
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
        <dialog
          ref={dialogRef}
          className="product-dialog menu-dialog"
          aria-label={product.name}
          onCancel={(event) => {
            event.preventDefault();
            setOpen(false);
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="menu-modal-head">
            <h2>{product.name}</h2>
            <button
              className="icon"
              type="button"
              aria-label="Close dialog"
              onClick={() => setOpen(false)}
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
              <section
                className="extras-group ingredient-removals"
                aria-label="Without ingredients"
              >
                <h3>
                  Without <span className="tiny">· Optional</span>
                </h3>
                {product.removableIngredients.map((entry) => (
                  <label
                    key={entry.id}
                    className={`mod-option ingredient-removal${removedIds.includes(entry.id) ? ' selected' : ''}`}
                  >
                    <Minus size={18} aria-hidden="true" />
                    <span>Without {entry.label}</span>
                    <input
                      type="checkbox"
                      checked={removedIds.includes(entry.id)}
                      onChange={() =>
                        setRemovedIds((current) =>
                          current.includes(entry.id)
                            ? current.filter((id) => id !== entry.id)
                            : [...current, entry.id],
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
                  Make it yours <span className="tiny">· Optional extras</span>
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
                Extra choices changed. Close and reopen this product to review.
              </p>
            )}
            {removalUnavailable && (
              <p role="alert" className="ingredient-without">
                Ingredient choices changed. Close and reopen this product to review.
              </p>
            )}
            {product.is_combo && (
              <p className="note">Choose the included drink when you check out.</p>
            )}
          </div>
          <div className="menu-modal-foot">
            <div className="stepper">
              <button
                type="button"
                aria-label="Decrease quantity"
                disabled={quantity <= 1}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              >
                <Minus size={18} />
              </button>
              <span>{quantity}</span>
              <button
                type="button"
                aria-label="Increase quantity"
                onClick={() => setQuantity((q) => q + 1)}
              >
                <Plus size={18} />
              </button>
            </div>
            <button
              type="button"
              className="primary"
              disabled={unavailable || removalUnavailable || extraUnavailable}
              onClick={add}
            >
              Add · {menuMoney(unitPrice * quantity)}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
