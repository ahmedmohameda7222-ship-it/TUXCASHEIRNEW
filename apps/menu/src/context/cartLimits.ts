import type { CartItem } from './CartContext';

export const CART_MAX_QUANTITY = 100;
export const CART_MAX_LINES = 50;

export function cartLimitExcess(items: readonly Pick<CartItem, 'quantity'>[]): number {
  return (
    Math.max(0, items.length - CART_MAX_LINES) +
    items.reduce((sum, item) => sum + Math.max(0, item.quantity - CART_MAX_QUANTITY), 0)
  );
}

export function assertCartLimits(items: readonly Pick<CartItem, 'quantity'>[]): void {
  if (items.length > CART_MAX_LINES)
    throw new Error('Your bag can contain up to 50 different product lines.');
  if (
    items.some(
      (item) =>
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > CART_MAX_QUANTITY,
    )
  )
    throw new Error('Each product line can contain up to 100 items.');
}

export function splitCartLine(items: CartItem[], lineId: string, nextId: string): CartItem[] {
  const index = items.findIndex((item) => item.id === lineId);
  const item = items[index];
  if (!item || item.quantity <= 1 || items.some((line) => line.id === nextId))
    throw new Error('This product line cannot be split.');
  const result = [...items];
  result.splice(
    index,
    1,
    { ...item, quantity: item.quantity - 1 },
    {
      ...item,
      id: nextId,
      baseProductId: item.baseProductId ?? item.id,
      baseProductName: item.baseProductName ?? item.name,
      quantity: 1,
    },
  );
  assertCartLimits(result);
  return result;
}
