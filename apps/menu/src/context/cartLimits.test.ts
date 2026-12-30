import { describe, expect, it } from 'vitest';
import { assertCartLimits, cartLimitExcess, splitCartLine } from './cartLimits';
import type { CartItem } from './CartContext';

const line = (id: string, quantity = 1): CartItem => ({ id, name: 'Combo', price: 250, quantity });

describe('cart contract limits and independently selectable combos', () => {
  it('accepts 100 units and 50 lines but refuses 101 units or 51 lines before persistence', () => {
    const valid = Array.from({ length: 50 }, (_, index) => line(String(index), 100));
    expect(() => assertCartLimits(valid)).not.toThrow();
    expect(() => assertCartLimits([line('oversized', 101)])).toThrow('100 items');
    expect(() => assertCartLimits([...valid, line('51')])).toThrow('50 different');
    expect(cartLimitExcess([...valid, line('51', 101)])).toBe(2);
  });
  it('splits a combo into separately selectable lines without changing quantity or extras', () => {
    const original = { ...line('base', 3), extras: [{ id: 'extra', name: 'Sauce', price: 10 }] };
    const split = splitCartLine([original], 'base', 'new');
    expect(split.map((item) => item.quantity)).toEqual([2, 1]);
    expect(split[1]).toMatchObject({ id: 'new', baseProductId: 'base', extras: original.extras });
    expect(original.quantity).toBe(3);
    expect(() => splitCartLine(split, 'new', 'another')).toThrow('cannot be split');
    expect(() =>
      splitCartLine(
        [original, ...Array.from({ length: 49 }, (_, i) => line(String(i)))],
        'base',
        'next',
      ),
    ).toThrow('50 different');
  });
});
