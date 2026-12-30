import { Minus, Plus, ShoppingBag, Pencil, Trash2 } from 'lucide-react';
import { resolveMenuIngredientRemovals } from '@/context/menuProjection';
import { useCart } from '@/context/CartContext';
import { useMenu } from '@/context/MenuContext';
import { menuMoney } from '@/lib/menu-presentation';
import { CartLinePhoto } from './ProductOrderCard';
export function DesktopBag() {
  const { items, totalItems, removeFromCart, adjustQuantity, setIsCartOpen, requestProductEdit } =
    useCart();
  const { products, extrasByProduct, checkoutPolicy } = useMenu();
  const units = items.map((item) => {
    const id = item.baseProductId ?? item.id;
    const current = products.find((product) => product.id === id);
    if (
      !current?.is_active ||
      current.price_minor <= 0 ||
      resolveMenuIngredientRemovals(
        current.removableIngredients ?? [],
        item.removedIngredients ?? [],
      ) === null
    )
      return null;
    let amount = current.price;
    for (const selected of item.extras ?? []) {
      const extra = extrasByProduct[id]?.find((option) => option.id === selected.id);
      if (!extra) return null;
      amount += extra.price;
    }
    return amount;
  });
  const valid = units.every((unit) => unit !== null);
  const subtotal = items.reduce((sum, item, i) => sum + (units[i] ?? 0) * item.quantity, 0);
  return (
    <aside className="desktop-bag" aria-label="Your bag">
      <div className="cart-head">
        <h2>Your bag</h2>
        <span className="tiny">
          {totalItems} {totalItems === 1 ? 'item' : 'items'}
        </span>
      </div>
      {items.length === 0 ? (
        <div className="empty-cart">
          <ShoppingBag />
          <strong>Your bag is empty</strong>
          <p>Find something delicious on the menu.</p>
        </div>
      ) : (
        <>
          <div>
            {items.map((item, i) => (
              <div className="line-item" key={item.id}>
                <div className="line-main">
                  <CartLinePhoto
                    product={products.find(
                      (product) => product.id === (item.baseProductId ?? item.id),
                    )}
                  />
                  <div className="line-description">
                    <span>{item.baseProductName || item.name}</span>
                    {item.extras?.length ? (
                      <p>{item.extras.map((e) => e.name).join(' · ')}</p>
                    ) : null}
                    {item.removedIngredients?.map((entry) => (
                      <p key={entry.id} className="ingredient-without">
                        Without {entry.label}
                      </p>
                    ))}
                  </div>
                  <span>
                    {units[i] === null ? 'Unavailable' : menuMoney((units[i] ?? 0) * item.quantity)}
                  </span>
                </div>
                <div className="line-quantity">
                  <div className="stepper">
                    <button
                      type="button"
                      aria-label={`Decrease ${item.name} quantity`}
                      onClick={() => adjustQuantity(item.id, -1)}
                    >
                      <Minus size={16} />
                    </button>
                    <span>{item.quantity}</span>
                    <button
                      type="button"
                      aria-label={`Increase ${item.name} quantity`}
                      disabled={item.quantity >= 100}
                      onClick={() => adjustQuantity(item.id, 1)}
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="bag-line-edit"
                    onClick={() => requestProductEdit(item.id)}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    Edit product
                  </button>
                  <button
                    type="button"
                    className="bag-line-remove"
                    onClick={() => removeFromCart(item.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="total-row">
            <span>Subtotal</span>
            <span>{valid ? menuMoney(subtotal) : 'Unavailable'}</span>
          </div>
          <button className="primary" type="button" onClick={() => setIsCartOpen(true)}>
            {checkoutPolicy?.available && valid ? 'Checkout' : 'Review bag'}
          </button>
          {checkoutPolicy?.available && (
            <p className="tiny">
              {checkoutPolicy.orderTypes.includes('Delivery')
                ? 'Pay at pickup or delivery.'
                : 'Pay when you collect.'}
            </p>
          )}
        </>
      )}
    </aside>
  );
}
