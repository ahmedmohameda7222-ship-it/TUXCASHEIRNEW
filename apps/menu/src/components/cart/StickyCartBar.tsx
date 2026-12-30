import { useCart } from '@/context/CartContext';
import { useMenu } from '@/context/MenuContext';
import './cart-v14.css';
import {
  menuUnitPrice,
  sumMenuPrices,
  resolveMenuExtraSelections,
  resolveMenuIngredientRemovals,
} from '@/context/menuProjection';

export function StickyCartBar() {
  const { items, totalItems, setIsCartOpen, isCartOpen } = useCart();
  const { products, extrasByProduct } = useMenu();

  // Reprice saved cart lines against the same published values used in CartDrawer.
  // A product/extras removal must not leave an obsolete price visible.
  const canonicalTotal = items.reduce<number | null>((total, item) => {
    if (total === null) return null;
    const productId = item.baseProductId ?? item.id;
    const currentProduct = products.find((product) => product.id === productId);
    if (
      currentProduct === undefined ||
      !currentProduct.is_active ||
      currentProduct.price_minor <= 0 ||
      resolveMenuIngredientRemovals(
        currentProduct.removableIngredients ?? [],
        item.removedIngredients ?? [],
      ) === null
    )
      return null;

    const selected = resolveMenuExtraSelections(
      extrasByProduct[productId] ?? [],
      item.extras ?? [],
    );
    if (selected === null) return null;
    return sumMenuPrices([
      { unitPrice: total, quantity: 1 },
      {
        unitPrice: menuUnitPrice(currentProduct.price, selected, item.quantity),
        quantity: item.quantity,
      },
    ]);
  }, 0);

  if (totalItems === 0 || isCartOpen) return null;

  return (
    <div className="v14-cart-sticky">
      <button onClick={() => setIsCartOpen(true)} aria-label="View bag">
        <span>
          Your bag · {totalItems} {totalItems === 1 ? 'item' : 'items'}
        </span>
        <span>
          {canonicalTotal === null
            ? 'Price unavailable'
            : `EGP ${canonicalTotal.toLocaleString('en-EG', { maximumFractionDigits: 2 })}`}{' '}
          →
        </span>
      </button>
    </div>
  );
}
