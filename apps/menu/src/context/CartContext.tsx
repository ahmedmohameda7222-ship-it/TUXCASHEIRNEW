import React, { createContext, useContext, useState, useEffect, useRef } from 'react';

export interface CartExtra {
  id: string;
  name: string;
  price: number;
}

export interface CartProduct {
  id: string;
  name: string;
  description?: string;
  price: number;
  image_url?: string;
  is_best_seller?: boolean;
  baseProductId?: string;
  baseProductName?: string;
  extras?: CartExtra[];
  removedIngredients?: readonly { id: string; label: string }[];
}

export interface CartItem extends CartProduct {
  quantity: number;
}

interface CartContextType {
  items: CartItem[];
  addToCart: (product: CartProduct, quantity?: number) => void;
  removeFromCart: (productId: string) => void;
  updateQuantity: (productId: string, quantity: number) => void;
  editIngredientRemovals: (
    productId: string,
    removals: NonNullable<CartProduct['removedIngredients']>,
  ) => void;
  clearCart: () => void;
  settleSubmittedCart: (expectedSnapshot: string | null, mayClear: boolean) => void;
  totalItems: number;
  totalPrice: number;
  isCartOpen: boolean;
  setIsCartOpen: (isOpen: boolean) => void;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(() => {
    const savedCart = localStorage.getItem('tux-cart');
    if (savedCart) {
      try {
        return JSON.parse(savedCart);
      } catch (e) {
        console.error('Failed to parse cart from local storage', e);
        return [];
      }
    }
    return [];
  });

  const [isCartOpen, setIsCartOpen] = useState(false);
  const adoptedCart = useRef<CartItem[] | null>(null);

  useEffect(() => {
    if (adoptedCart.current === items) {
      adoptedCart.current = null;
      return;
    }
    localStorage.setItem('tux-cart', JSON.stringify(items));
  }, [items]);

  const sameRemovals = (a: CartProduct, b: CartProduct) => {
    const left = a.removedIngredients ?? [];
    const right = b.removedIngredients ?? [];
    return (
      left.length === right.length &&
      left.every((entry) =>
        right.some((other) => entry.id === other.id && entry.label === other.label),
      )
    );
  };
  const addToCart = (product: CartProduct, quantity: number = 1) => {
    const duplicateLineId = `${product.id}__line__${crypto.randomUUID()}`;
    setItems((prevItems) => {
      const existingItem = prevItems.find((item) => {
        const existingExtras = item.extras ?? [];
        const newExtras = product.extras ?? [];
        return (
          (item.baseProductId ?? item.id) === (product.baseProductId ?? product.id) &&
          existingExtras.length === newExtras.length &&
          existingExtras.every((entry) => newExtras.some((extra) => extra.id === entry.id)) &&
          sameRemovals(item, product)
        );
      });
      if (existingItem) {
        return prevItems.map((item) =>
          item.id === existingItem.id ? { ...item, quantity: item.quantity + quantity } : item,
        );
      }
      // Checkout edits keep the line identity so combo selections survive. If a
      // subsequent add targets its original ID but has different removals, never merge.
      const collision = prevItems.some((item) => item.id === product.id);
      return [
        ...prevItems,
        {
          ...product,
          ...(collision
            ? {
                id: duplicateLineId,
                baseProductId: product.baseProductId ?? product.id,
                baseProductName: product.baseProductName ?? product.name,
              }
            : {}),
          quantity,
        },
      ];
    });
  };

  const removeFromCart = (productId: string) => {
    setItems((prevItems) => prevItems.filter((item) => item.id !== productId));
  };

  const updateQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setItems((prevItems) =>
      prevItems.map((item) => (item.id === productId ? { ...item, quantity } : item)),
    );
  };

  const editIngredientRemovals: CartContextType['editIngredientRemovals'] = (
    productId,
    removals,
  ) => {
    setItems((previous) =>
      previous.map((item) =>
        item.id === productId ? { ...item, removedIngredients: [...removals] } : item,
      ),
    );
  };

  const clearCart = () => {
    localStorage.setItem('tux-cart', JSON.stringify([]));
    setItems([]);
  };

  const settleSubmittedCart = (expectedSnapshot: string | null, mayClear: boolean) => {
    const persisted = localStorage.getItem('tux-cart');
    // Another tab can edit the shared cart independently of the checkout lock.
    // A previous account's success must not erase a newer cart.
    if (mayClear && expectedSnapshot !== null && persisted === expectedSnapshot) {
      clearCart();
      return;
    }
    const fresh: unknown = JSON.parse(persisted ?? '[]');
    if (!Array.isArray(fresh)) throw new Error('checkout_cart_storage_invalid');
    const next = fresh as CartItem[];
    adoptedCart.current = next;
    setItems(next); // Do not write the adopted snapshot back over later tab edits.
  };

  const totalItems = items.reduce((sum, item) => sum + item.quantity, 0);
  const totalPrice = items.reduce((sum, item) => sum + item.price * item.quantity, 0);

  return (
    <CartContext.Provider
      value={{
        items,
        addToCart,
        removeFromCart,
        updateQuantity,
        editIngredientRemovals,
        clearCart,
        settleSubmittedCart,
        totalItems,
        totalPrice,
        isCartOpen,
        setIsCartOpen,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
