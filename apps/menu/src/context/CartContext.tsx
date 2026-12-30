import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { withCartMutationLock } from '../lib/checkout-attempt';
import { toast } from '../hooks/use-toast';
import { assertCartLimits, cartLimitExcess, splitCartLine } from './cartLimits';
import { savedExtraQuantity } from './menuProjection';

export interface CartExtra {
  id: string;
  name: string;
  price: number;
  /** Older saved carts predate quantity controls and imply one selected extra. */
  quantity?: number;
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

export type CartStorageStatus = 'ready' | 'unavailable' | 'invalid';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

// Cart data is browser-owned and may survive many app versions. Validate before
// any rendering/arithmetic; never overwrite a malformed snapshot implicitly.
function isSavedCart(value: unknown): value is CartItem[] {
  return (
    Array.isArray(value) &&
    value.length <= 1000 &&
    value.every(
      (item: unknown) =>
        isRecord(item) &&
        isText(item.id) &&
        isText(item.name) &&
        isPrice(item.price) &&
        Number.isSafeInteger(item.quantity) &&
        typeof item.quantity === 'number' &&
        item.quantity > 0 &&
        item.quantity <= 10000 &&
        (item.baseProductId === undefined || isText(item.baseProductId)) &&
        (item.baseProductName === undefined || isText(item.baseProductName)) &&
        (item.extras === undefined ||
          (Array.isArray(item.extras) &&
            item.extras.every(
              (extra: unknown) =>
                isRecord(extra) &&
                isText(extra.id) &&
                isText(extra.name) &&
                isPrice(extra.price) &&
                (extra.quantity === undefined ||
                  (typeof extra.quantity === 'number' &&
                    Number.isSafeInteger(extra.quantity) &&
                    extra.quantity >= 1 &&
                    extra.quantity <= 100)),
            ))) &&
        (item.removedIngredients === undefined ||
          (Array.isArray(item.removedIngredients) &&
            item.removedIngredients.every(
              (entry: unknown) => isRecord(entry) && isText(entry.id) && isText(entry.label),
            ))),
    )
  );
}

function readSavedCart(): { items: CartItem[]; status: CartStorageStatus } {
  let saved: string | null;
  try {
    saved = localStorage.getItem('tux-cart');
  } catch {
    return { items: [], status: 'unavailable' };
  }
  if (saved === null) return { items: [], status: 'ready' };
  try {
    const value: unknown = JSON.parse(saved);
    if (isSavedCart(value)) return { items: value, status: 'ready' };
  } catch {
    // Don't erase unknown or damaged legacy data without the customer's action.
  }
  return { items: [], status: 'invalid' };
}

interface CartContextType {
  items: CartItem[];
  storageStatus: CartStorageStatus;
  addToCart: (product: CartProduct, quantity?: number) => Promise<boolean>;
  removeFromCart: (productId: string) => void;
  splitComboLine: (lineId: string) => Promise<void>;
  adjustQuantity: (productId: string, delta: number) => void;
  replaceCartProduct: (
    expectedCartSnapshot: string,
    lineId: string,
    product: CartProduct,
    quantity: number,
  ) => void;
  productEditRequest: string | null;
  requestProductEdit: (lineId: string) => void;
  clearProductEditRequest: () => void;
  clearCart: () => void;
  clearBrowsingBag: () => boolean;
  settleSubmittedCart: (expectedSnapshot: string | null, mayClear: boolean) => void;
  totalItems: number;
  totalPrice: number;
  isCartOpen: boolean;
  setIsCartOpen: (isOpen: boolean) => void;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [initialCart] = useState(() => {
    const saved = readSavedCart();
    return !navigator.locks?.request && saved.status === 'ready'
      ? { ...saved, status: 'unavailable' as const }
      : saved;
  });
  const [items, setItems] = useState<CartItem[]>(initialCart.items);
  const [storageStatus, setStorageStatus] = useState<CartStorageStatus>(initialCart.status);

  const [isCartOpen, setIsCartOpen] = useState(false);
  const [productEditRequest, setProductEditRequest] = useState<string | null>(null);
  const requestProductEdit = (lineId: string) => {
    setProductEditRequest(lineId);
    setIsCartOpen(true);
  };
  const clearProductEditRequest = () => setProductEditRequest(null);
  const itemsRef = useRef(items);
  const ephemeral = useRef(initialCart.status === 'unavailable');
  const adopt = (next: CartItem[]) => {
    itemsRef.current = next;
    setItems(next);
  };
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== 'tux-cart' && event.key !== null) return;
      const fresh = readSavedCart();
      if (ephemeral.current) return;
      adopt(fresh.items);
      setStorageStatus(fresh.status);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  // Every cart writer shares the bag lock. Never let a delayed React
  // effect overwrite another tab's durable write or an order being submitted.
  const mutateCart = async (change: (current: CartItem[]) => CartItem[], expected?: string) => {
    // Older browsers can inspect and customize local products, but must never
    // write a shared basket or submit an order without a real atomic lock.
    if (!navigator.locks?.request) {
      if (storageStatus === 'invalid')
        throw new Error('Your saved bag cannot be edited safely. Review your bag.');
      const current = itemsRef.current;
      if (expected !== undefined && JSON.stringify(current) !== expected)
        throw new Error('Your bag changed. Review it and try again.');
      const next = change(current);
      const oldExcess = cartLimitExcess(current);
      if (!oldExcess || cartLimitExcess(next) >= oldExcess) assertCartLimits(next);
      ephemeral.current = true;
      adopt(next);
      setStorageStatus('unavailable');
      return false;
    }
    try {
      return await withCartMutationLock(async () => {
        const fresh = readSavedCart();
        if (fresh.status === 'invalid') {
          adopt(fresh.items);
          setStorageStatus(fresh.status);
          throw new Error('Your saved bag cannot be edited safely. Review your bag.');
        }
        // A denied browser may browse/mutate an ephemeral bag, but never place
        // an order until durable storage works. Do not lose that browsing state.
        const current =
          fresh.status === 'unavailable' || ephemeral.current ? itemsRef.current : fresh.items;
        if (expected !== undefined && JSON.stringify(current) !== expected) {
          adopt(current);
          setStorageStatus(ephemeral.current ? 'unavailable' : fresh.status);
          throw new Error('Your bag changed in another tab. Review it and try again.');
        }
        const next = change(current);
        const previousExcess = cartLimitExcess(current);
        if (!previousExcess || cartLimitExcess(next) >= previousExcess) assertCartLimits(next);
        if (fresh.status === 'unavailable' || ephemeral.current) {
          ephemeral.current = true;
          adopt(next);
          setStorageStatus('unavailable');
          return false;
        }
        try {
          localStorage.setItem('tux-cart', JSON.stringify(next));
        } catch {
          ephemeral.current = true;
          adopt(next);
          setStorageStatus('unavailable');
          return false;
        }
        adopt(next);
        setStorageStatus('ready');
        return true;
      });
    } catch (reason) {
      if (reason instanceof Error && reason.message.startsWith('checkout_lock_'))
        throw new Error(
          'Your bag is busy or unavailable. Wait for checkout to finish and try again.',
          { cause: reason },
        );
      throw reason;
    }
  };
  const reportMutation = (reason: unknown) =>
    toast({
      title: reason instanceof Error ? reason.message : 'Could not update your bag.',
      variant: 'destructive',
    });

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
  const addToCart = async (product: CartProduct, quantity: number = 1) => {
    const duplicateLineId = `${product.id}__line__${crypto.randomUUID()}`;
    return mutateCart((prevItems) => {
      const existingItem = prevItems.find((item) => {
        const existingExtras = item.extras ?? [];
        const newExtras = product.extras ?? [];
        return (
          (item.baseProductId ?? item.id) === (product.baseProductId ?? product.id) &&
          existingExtras.length === newExtras.length &&
          existingExtras.every((entry) =>
            newExtras.some(
              (extra) =>
                extra.id === entry.id && savedExtraQuantity(extra) === savedExtraQuantity(entry),
            ),
          ) &&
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
    void mutateCart(
      (current) => current.filter((item) => item.id !== productId),
      JSON.stringify(itemsRef.current),
    ).catch(reportMutation);
  };

  // Preserve every queued stepper click by applying its delta to the latest
  // durable quantity, not an absolute number captured by a stale render.
  const adjustQuantity = (productId: string, delta: number) => {
    const expectedLine = itemsRef.current.find((item) => item.id === productId);
    if (!expectedLine || !Number.isSafeInteger(delta)) return;
    const signature = (item: CartItem) => JSON.stringify({ ...item, quantity: 0 });
    void mutateCart((current) => {
      const currentLine = current.find((item) => item.id === productId);
      if (!currentLine || signature(currentLine) !== signature(expectedLine))
        throw new Error('This product changed in another tab. Review your bag and try again.');
      const quantity = currentLine.quantity + delta;
      return quantity <= 0
        ? current.filter((item) => item.id !== productId)
        : current.map((item) => (item.id === productId ? { ...item, quantity } : item));
    }).catch(reportMutation);
  };

  const splitComboLine = async (lineId: string) => {
    const nextId = `${lineId}__line__${crypto.randomUUID()}`;
    await mutateCart(
      (current) => splitCartLine(current, lineId, nextId),
      JSON.stringify(itemsRef.current),
    );
  };

  // The caller holds the shared bag lock and checkout lock in that order of
  // acquisition: checkout first, then bag.
  // Persist the replacement before releasing it, never merge or rename lines.
  const replaceCartProduct: CartContextType['replaceCartProduct'] = (
    expectedCartSnapshot,
    lineId,
    product,
    quantity,
  ) => {
    const changed = 'Your bag changed. Close this editor and review your bag again.';
    if (
      storageStatus !== 'ready' ||
      JSON.stringify(itemsRef.current) !== expectedCartSnapshot ||
      localStorage.getItem('tux-cart') !== expectedCartSnapshot ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > 100
    )
      throw new Error(changed);
    const line = items.find((item) => item.id === lineId);
    if (!line || (line.baseProductId ?? line.id) !== (product.baseProductId ?? product.id))
      throw new Error(changed);
    const next = items.map((item) =>
      item.id === lineId
        ? {
            ...product,
            id: line.id,
            baseProductId: line.baseProductId ?? line.id,
            baseProductName: product.baseProductName ?? product.name,
            quantity,
          }
        : item,
    );
    try {
      localStorage.setItem('tux-cart', JSON.stringify(next));
    } catch {
      setStorageStatus('unavailable');
      throw new Error('Your bag could not be saved. Enable browser storage and try again.');
    }
    adopt(next);
  };

  const clearBrowsingBag = () => {
    if (!ephemeral.current) return false;
    adopt([]);
    return true; // deliberately no durable write or journal retirement
  };

  const clearCart = () => {
    localStorage.setItem('tux-cart', JSON.stringify([]));
    setStorageStatus('ready');
    ephemeral.current = false;
    itemsRef.current = [];
    setItems([]);
  };

  const settleSubmittedCart = (expectedSnapshot: string | null, mayClear: boolean) => {
    const persisted = localStorage.getItem('tux-cart');
    // The caller holds both locks. Another tab may have edited the cart
    // during the network send, after the original request was durably claimed.
    // A previous account's success must not erase a newer cart.
    if (mayClear && expectedSnapshot !== null && persisted === expectedSnapshot) {
      clearCart();
      return;
    }
    const fresh: unknown = JSON.parse(persisted ?? '[]');
    if (!isSavedCart(fresh)) throw new Error('checkout_cart_storage_invalid');
    const next = fresh;
    adopt(next); // Do not write the adopted snapshot back over later tab edits.
  };

  const totalItems = items.reduce((sum, item) => sum + item.quantity, 0);
  const totalPrice = items.reduce((sum, item) => sum + item.price * item.quantity, 0);

  return (
    <CartContext.Provider
      value={{
        items,
        storageStatus,
        addToCart,
        removeFromCart,
        splitComboLine,
        adjustQuantity,
        replaceCartProduct,
        productEditRequest,
        requestProductEdit,
        clearProductEditRequest,
        clearCart,
        clearBrowsingBag,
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
