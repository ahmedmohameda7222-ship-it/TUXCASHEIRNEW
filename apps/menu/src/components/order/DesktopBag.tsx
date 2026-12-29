import { Minus, Plus, ShoppingBag } from 'lucide-react';
import { resolveMenuIngredientRemovals } from '@/context/menuProjection';
import { useCart } from '@/context/CartContext';
import { useMenu } from '@/context/MenuContext';
import { menuMoney } from '@/lib/menu-presentation';
export function DesktopBag() {
  const { items, totalItems, removeFromCart, updateQuantity, setIsCartOpen, requestProductEdit } =
    useCart();
  const { products, extrasByProduct, checkoutPolicy } = useMenu();
  const units = items.map((item) => {
    const id = item.baseProductId ?? item.id;
    const current = products.find((product) => product.id === id);
    if (
      !current?.is_active ||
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
                  <span>{item.name}</span>
                  <span>
                    {units[i] === null ? 'Unavailable' : menuMoney((units[i] ?? 0) * item.quantity)}
                  </span>
                </div>
                {item.extras?.length ? <p>{item.extras.map((e) => e.name).join(' · ')}</p> : null}
                {item.removedIngredients?.map((entry) => (
                  <p key={entry.id} className="ingredient-without">
                    Without {entry.label}
                  </p>
                ))}
                <div className="line-quantity">
                  <div className="stepper">
                    <button
                      type="button"
                      aria-label={`Decrease ${item.name} quantity`}
                      onClick={() => updateQuantity(item.id, item.quantity - 1)}
                    >
                      <Minus size={16} />
                    </button>
                    <span>{item.quantity}</span>
                    <button
                      type="button"
                      aria-label={`Increase ${item.name} quantity`}
                      onClick={() => updateQuantity(item.id, item.quantity + 1)}
                    >
                      <Plus size={16} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="tiny remove-item"
                    onClick={() => requestProductEdit(item.id)}
                  >
                    Edit product
                  </button>
                  <button
                    type="button"
                    className="tiny remove-item"
                    onClick={() => removeFromCart(item.id)}
                  >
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
          <p className="tiny">Pay when you collect</p>
        </>
      )}
    </aside>
  );
}
