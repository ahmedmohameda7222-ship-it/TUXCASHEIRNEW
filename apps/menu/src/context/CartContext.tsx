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

  const addToCart = (product: CartProduct, quantity: number = 1) => {
    setItems((prevItems) => {
      const existingItem = prevItems.find((item) => item.id === product.id);
      if (existingItem) {
        return prevItems.map((item) =>
          item.id === product.id ? { ...item, quantity: item.quantity + quantity } : item,
        );
      }
      return [...prevItems, { ...product, quantity }];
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
