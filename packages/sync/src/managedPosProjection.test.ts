import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  instant,
  moneyMinor,
  parseEntityId,
  type ShopId,
  type BusinessDayId,
  type ProductId,
  type MenuCategoryId,
  type OrderTypeId,
  type PaymentMethodId,
  type DraftLineId,
  type OperationsConfigurationSnapshot,
  type OrderDraft,
} from '@tux/domain';
import { managedPosProjection } from './managedPosProjection';
it('server derives exact split tender and price from published configuration, rejects client price/role scope tamper', () => {
  const shopId = parseEntityId<ShopId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID()),
    productId = parseEntityId<ProductId>(randomUUID()),
    categoryId = parseEntityId<MenuCategoryId>(randomUUID()),
    orderTypeId = parseEntityId<OrderTypeId>(randomUUID()),
    cash = parseEntityId<PaymentMethodId>(randomUUID()),
    digital = parseEntityId<PaymentMethodId>(randomUUID()),
    at = instant('2026-12-28T15:00:00Z');
  const config: OperationsConfigurationSnapshot = {
    shopId,
    version: 1,
    updatedAt: at,
    categories: [{ id: categoryId, shopId, name: 'Burgers', active: true, sortOrder: 0 }],
    products: [
      {
        id: productId,
        shopId,
        categoryId,
        name: 'Burger',
        description: null,
        priceMinor: moneyMinor(10000),
        imageKey: null,
        active: true,
        soldOut: false,
        isCombo: false,
        sortOrder: 0,
      },
    ],
    modifiers: [],
    productModifierLinks: [],
    comboBeverageOptions: [],
    recipeLines: [],
    orderTypes: [
      {
        id: orderTypeId,
        shopId,
        name: 'Pickup',
        behavior: 'TAKE_AWAY',
        active: true,
        sortOrder: 0,
      },
    ],
    deliveryZones: [],
    paymentMethods: [
      {
        id: cash,
        shopId,
        displayName: 'Cash',
        logicType: 'CASH',
        requiresReconciliation: true,
        active: true,
        sortOrder: 0,
      },
      {
        id: digital,
        shopId,
        displayName: 'InstaPay',
        logicType: 'DIGITAL',
        requiresReconciliation: true,
        active: true,
        sortOrder: 1,
      },
    ],
  };
  const draft: OrderDraft = {
    shopId,
    businessDayId,
    draftScopeId: 'managed-phone',
    revision: 0,
    updatedAt: at,
    checkoutIntentKey: randomUUID(),
    orderTypeId,
    lines: [
      {
        id: parseEntityId<DraftLineId>(randomUUID()),
        productId,
        productName: 'Burger',
        unitPriceMinor: moneyMinor(10000),
        quantity: 1,
        modifiers: [],
        comboBeverages: [],
        itemNote: null,
        addedSequence: 1,
      },
    ],
    orderNote: null,
    discountMinor: moneyMinor(0),
    payment: { mode: 'SPLIT', methodAId: cash, amountAMinor: moneyMinor(4001), methodBId: digital },
    delivery: {
      displayPhone: '',
      normalizedPhone: '',
      customerName: '',
      address: '',
      zoneId: null,
      zoneLabel: '',
      configuredFeeMinor: moneyMinor(0),
      finalFeeMinor: moneyMinor(0),
    },
  };
  const scope = { shopId, businessDayId, configurationVersion: 1 };
  const result = managedPosProjection(draft, config, scope);
  expect(result.projection).toMatchObject({
    totalMinor: 10000,
    payments: [
      { method: { id: cash }, allocatedMinor: 4001, receivedMinor: 4001, changeMinor: 0 },
      { method: { id: digital }, allocatedMinor: 5999, receivedMinor: null, changeMinor: null },
    ],
  });
  expect(() =>
    managedPosProjection(
      { ...draft, lines: [{ ...draft.lines[0]!, unitPriceMinor: moneyMinor(1) }] },
      config,
      scope,
    ),
  ).toThrow();
  expect(() =>
    managedPosProjection(draft, config, { ...scope, businessDayId: randomUUID() }),
  ).toThrow(/scope/);
  expect(() => managedPosProjection(draft, config, { ...scope, configurationVersion: 2 })).toThrow(
    /scope/,
  );
});
