import { describe, expect, it } from 'vitest';
import type { OperationsConfigurationSnapshot, Product } from './catalog';
import {
  addProductUnit,
  applyDeliveryZone,
  decrementProductUnit,
  duplicateDraftLineUnit,
  productQuantityInDraft,
} from './draftOperations';
import {
  parseEntityId,
  type BusinessDayId,
  type DeliveryZoneId,
  type DraftLineId,
  type MenuCategoryId,
  type ModifierId,
  type ProductId,
  type ShopId,
} from './ids';
import { moneyMinor, ZERO_MONEY } from './money';
import type { OrderDraft } from './orderDraft';
import { instant } from './time';
import { validateOrderDraft } from './orderValidation';

const SHOP_ID = parseEntityId<ShopId>('10000000-0000-4000-8000-000000000001');
const BUSINESS_DAY_ID = parseEntityId<BusinessDayId>('20000000-0000-4000-8000-000000000001');
const CATEGORY_ID = parseEntityId<MenuCategoryId>('30000000-0000-4000-8000-000000000001');
const BURGER_ID = parseEntityId<ProductId>('40000000-0000-4000-8000-000000000001');
const COMBO_ID = parseEntityId<ProductId>('40000000-0000-4000-8000-000000000002');
const DRINK_ID = parseEntityId<ProductId>('40000000-0000-4000-8000-000000000003');
const SOLD_OUT_ID = parseEntityId<ProductId>('40000000-0000-4000-8000-000000000004');
const MODIFIER_ID = parseEntityId<ModifierId>('50000000-0000-4000-8000-000000000001');
const ZONE_ID = parseEntityId<DeliveryZoneId>('60000000-0000-4000-8000-000000000001');

function product(input: Partial<Product> & Pick<Product, 'id' | 'name'>): Product {
  return {
    id: input.id,
    shopId: SHOP_ID,
    categoryId: CATEGORY_ID,
    name: input.name,
    description: null,
    priceMinor: input.priceMinor ?? moneyMinor(16_000),
    imageKey: null,
    active: input.active ?? true,
    soldOut: input.soldOut ?? false,
    isCombo: input.isCombo ?? false,
    sortOrder: input.sortOrder ?? 0,
  };
}

function configuration(): OperationsConfigurationSnapshot {
  return {
    shopId: SHOP_ID,
    version: 1,
    updatedAt: instant('2026-08-18T10:00:00.000Z'),
    categories: [{ id: CATEGORY_ID, shopId: SHOP_ID, name: 'Burgers', sortOrder: 0, active: true }],
    products: [
      product({ id: BURGER_ID, name: 'Single Burger' }),
      product({
        id: COMBO_ID,
        name: 'Burger Combo',
        isCombo: true,
        priceMinor: moneyMinor(22_000),
      }),
      product({ id: DRINK_ID, name: 'Cola', priceMinor: ZERO_MONEY }),
      product({ id: SOLD_OUT_ID, name: 'Sold Out Burger', soldOut: true }),
    ],
    modifiers: [
      {
        id: MODIFIER_ID,
        shopId: SHOP_ID,
        name: 'Extra Cheese',
        priceMinor: moneyMinor(2_500),
        standaloneProductId: null,
        active: true,
        sortOrder: 0,
      },
    ],
    productModifierLinks: [
      {
        shopId: SHOP_ID,
        productId: BURGER_ID,
        modifierId: MODIFIER_ID,
        maxQuantity: 2,
        sortOrder: 0,
      },
    ],
    comboBeverageOptions: [
      { shopId: SHOP_ID, comboProductId: COMBO_ID, beverageProductId: DRINK_ID, sortOrder: 0 },
    ],
    recipeLines: [],
    orderTypes: [],
    paymentMethods: [],
    deliveryZones: [
      {
        id: ZONE_ID,
        shopId: SHOP_ID,
        name: 'Nasr City',
        feeMinor: moneyMinor(3_500),
        active: true,
        sortOrder: 0,
      },
    ],
  };
}

function emptyDraft(): OrderDraft {
  return {
    shopId: SHOP_ID,
    businessDayId: BUSINESS_DAY_ID,
    draftScopeId: 'test-scope',
    revision: 0,
    updatedAt: instant('2026-08-18T10:00:00.000Z'),
    checkoutIntentKey: 'checkout-intent',
    orderTypeId: null,
    lines: [],
    orderNote: null,
    discountMinor: ZERO_MONEY,
    delivery: {
      displayPhone: '',
      normalizedPhone: '',
      customerName: '',
      address: '',
      zoneId: null,
      zoneLabel: '',
      configuredFeeMinor: ZERO_MONEY,
      finalFeeMinor: ZERO_MONEY,
    },
    payment: { mode: 'NONE' },
  };
}

function lineId(value: number): DraftLineId {
  return parseEntityId<DraftLineId>(
    `70000000-0000-4000-8000-${value.toString().padStart(12, '0')}`,
  );
}

describe('draft operations', () => {
  it('merges identical non-combo additions while preserving total product quantity', () => {
    const config = configuration();
    const first = addProductUnit({
      draft: emptyDraft(),
      configuration: config,
      productId: BURGER_ID,
      lineId: lineId(1),
      addedSequence: 1,
    });
    const second = addProductUnit({
      draft: first,
      configuration: config,
      productId: BURGER_ID,
      lineId: lineId(2),
      addedSequence: 2,
    });

    expect(second.lines).toHaveLength(1);
    expect(second.lines[0]?.quantity).toBe(2);
    expect(second.lines[0]?.addedSequence).toBe(2);
    expect(productQuantityInDraft(second, BURGER_ID)).toBe(2);
  });

  it('duplicates an identical customized non-combo line unit', () => {
    const config = configuration();
    const customized = addProductUnit({
      draft: emptyDraft(),
      configuration: config,
      productId: BURGER_ID,
      lineId: lineId(1),
      addedSequence: 1,
      customization: {
        modifiers: [{ modifierId: MODIFIER_ID, quantity: 2 }],
        comboBeverageProductIds: [],
        itemNote: 'No onions',
      },
    });

    const duplicated = duplicateDraftLineUnit({
      draft: customized,
      configuration: config,
      lineId: lineId(1),
      newLineId: lineId(2),
      addedSequence: 2,
    });

    expect(duplicated.lines).toHaveLength(1);
    expect(duplicated.lines[0]).toMatchObject({
      id: lineId(1),
      quantity: 2,
      itemNote: 'No onions',
      modifiers: [expect.objectContaining({ modifierId: MODIFIER_ID, quantity: 2 })],
    });
  });

  it('duplicates a combo as a second equivalent line instead of increasing combo quantity', () => {
    const config = configuration();
    const combo = addProductUnit({
      draft: emptyDraft(),
      configuration: config,
      productId: COMBO_ID,
      lineId: lineId(1),
      addedSequence: 1,
      customization: {
        modifiers: [],
        comboBeverageProductIds: [DRINK_ID],
        itemNote: 'No ice',
      },
    });

    const duplicated = duplicateDraftLineUnit({
      draft: combo,
      configuration: config,
      lineId: lineId(1),
      newLineId: lineId(2),
      addedSequence: 2,
    });

    expect(duplicated.lines).toHaveLength(2);
    expect(duplicated.lines.map((line) => line.quantity)).toEqual([1, 1]);
    expect(duplicated.lines[1]).toMatchObject({
      id: lineId(2),
      productId: COMBO_ID,
      itemNote: 'No ice',
      comboBeverages: [{ productId: DRINK_ID, label: 'Cola' }],
    });
  });

  it('rejects duplication of a missing draft line', () => {
    expect(() =>
      duplicateDraftLineUnit({
        draft: emptyDraft(),
        configuration: configuration(),
        lineId: lineId(1),
        newLineId: lineId(2),
        addedSequence: 2,
      }),
    ).toThrow('Draft line was not found.');
  });

  it('decrements the most recently added configuration deterministically', () => {
    const config = configuration();
    const plain = addProductUnit({
      draft: emptyDraft(),
      configuration: config,
      productId: BURGER_ID,
      lineId: lineId(1),
      addedSequence: 1,
    });
    const customized = addProductUnit({
      draft: plain,
      configuration: config,
      productId: BURGER_ID,
      lineId: lineId(2),
      addedSequence: 2,
      customization: {
        modifiers: [{ modifierId: MODIFIER_ID, quantity: 1 }],
        comboBeverageProductIds: [],
        itemNote: 'No onions',
      },
    });

    const decremented = decrementProductUnit(customized, BURGER_ID);
    expect(decremented.lines).toHaveLength(1);
    expect(decremented.lines[0]?.id).toBe(lineId(1));
    expect(decremented.lines[0]?.itemNote).toBeNull();
  });

  it('blocks Sold Out products from receiving new draft units', () => {
    expect(() =>
      addProductUnit({
        draft: emptyDraft(),
        configuration: configuration(),
        productId: SOLD_OUT_ID,
        lineId: lineId(1),
        addedSequence: 1,
      }),
    ).toThrow('Sold Out products cannot receive new draft units.');
  });

  it('requires exactly one allowed available beverage for each combo unit', () => {
    const config = configuration();
    expect(() =>
      addProductUnit({
        draft: emptyDraft(),
        configuration: config,
        productId: COMBO_ID,
        lineId: lineId(1),
        addedSequence: 1,
      }),
    ).toThrow('Each combo unit requires one included beverage selection.');

    const added = addProductUnit({
      draft: emptyDraft(),
      configuration: config,
      productId: COMBO_ID,
      lineId: lineId(1),
      addedSequence: 1,
      customization: {
        modifiers: [],
        comboBeverageProductIds: [DRINK_ID],
        itemNote: null,
      },
    });
    expect(added.lines[0]?.comboBeverages).toEqual([{ productId: DRINK_ID, label: 'Cola' }]);
  });

  it('enforces configured modifier eligibility and quantity limits', () => {
    expect(() =>
      addProductUnit({
        draft: emptyDraft(),
        configuration: configuration(),
        productId: BURGER_ID,
        lineId: lineId(1),
        addedSequence: 1,
        customization: {
          modifiers: [{ modifierId: MODIFIER_ID, quantity: 3 }],
          comboBeverageProductIds: [],
          itemNote: null,
        },
      }),
    ).toThrow('Selected modifier quantity exceeds its configured maximum.');
  });

  it('snapshots configured and editable final delivery fees when a zone is selected', () => {
    const zone = configuration().deliveryZones[0];
    if (zone === undefined) throw new Error('Expected delivery zone fixture.');

    const withZone = applyDeliveryZone(emptyDraft(), zone);
    expect(withZone.delivery.zoneId).toBe(ZONE_ID);
    expect(withZone.delivery.zoneLabel).toBe('Nasr City');
    expect(withZone.delivery.configuredFeeMinor).toBe(moneyMinor(3_500));
    expect(withZone.delivery.finalFeeMinor).toBe(moneyMinor(3_500));
  });
});

describe('published POS availability parity', () => {
  it('rejects adding a direct product when its category is disabled', () => {
    const config = configuration();
    const changed = {
      ...config,
      categories: config.categories.map((row) => ({ ...row, active: false })),
    };
    expect(() =>
      addProductUnit({
        draft: emptyDraft(),
        configuration: changed,
        productId: BURGER_ID,
        lineId: lineId(1),
        addedSequence: 1,
      }),
    ).toThrow(/unavailable/i);
  });

  it('rejects a linked extra whose standalone product is sold out', () => {
    const base = configuration();
    const config = {
      ...base,
      modifiers: base.modifiers.map((row) => ({ ...row, standaloneProductId: SOLD_OUT_ID })),
    };
    expect(() =>
      addProductUnit({
        draft: emptyDraft(),
        configuration: config,
        productId: BURGER_ID,
        lineId: lineId(1),
        addedSequence: 1,
        customization: {
          modifiers: [{ modifierId: MODIFIER_ID, quantity: 1 }],
          comboBeverageProductIds: [],
          itemNote: null,
        },
      }),
    ).toThrow(/unavailable/i);
  });

  it('rejects a combo beverage whose category becomes inactive', () => {
    const base = configuration();
    const drinksId = parseEntityId<MenuCategoryId>('30000000-0000-4000-8000-000000000002');
    const changed = {
      ...base,
      categories: [
        ...base.categories,
        { id: drinksId, shopId: SHOP_ID, name: 'Drinks', sortOrder: 1, active: false },
      ],
      products: base.products.map((row) =>
        row.id === DRINK_ID ? { ...row, categoryId: drinksId } : row,
      ),
    };
    expect(() =>
      addProductUnit({
        draft: emptyDraft(),
        configuration: changed,
        productId: COMBO_ID,
        lineId: lineId(1),
        addedSequence: 1,
        customization: { modifiers: [], comboBeverageProductIds: [DRINK_ID], itemNote: null },
      }),
    ).toThrow(/unavailable/i);
  });

  it('requires an uncommitted POS draft to review newly unavailable product and extra after refresh', () => {
    const base = configuration();
    const config = {
      ...base,
      modifiers: base.modifiers.map((row) => ({ ...row, standaloneProductId: DRINK_ID })),
    };
    const draft = addProductUnit({
      draft: emptyDraft(),
      configuration: config,
      productId: BURGER_ID,
      lineId: lineId(1),
      addedSequence: 1,
      customization: {
        modifiers: [{ modifierId: MODIFIER_ID, quantity: 1 }],
        comboBeverageProductIds: [],
        itemNote: null,
      },
    });
    const changedExtra = {
      ...config,
      version: 2,
      products: config.products.map((row) =>
        row.id === DRINK_ID ? { ...row, soldOut: true } : row,
      ),
    };
    expect(validateOrderDraft(draft, changedExtra, 'POS').issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'MODIFIER_UNAVAILABLE' })]),
    );
    const changedProduct = {
      ...config,
      version: 2,
      products: config.products.map((row) =>
        row.id === BURGER_ID ? { ...row, soldOut: true } : row,
      ),
    };
    expect(validateOrderDraft(draft, changedProduct, 'POS').issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'PRODUCT_UNAVAILABLE' })]),
    );
  });
});
