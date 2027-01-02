import { describe, expect, it } from 'vitest';
import type { DirectPurchase } from '@tux/admin-contracts';
import {
  appliedPurchaseFilterCount,
  calculateDirectPurchaseTotal,
  calculateDirectReturn,
  itemPurchaseHistory,
  itemPriceChange,
  paymentLabel,
  validateDirectPurchase,
} from './directPurchasePresentation';
const items = [
  {
    id: 'beef',
    name: 'Beef',
    unitLabel: 'kg',
    purchaseUnits: [
      { label: 'kg', baseMicrosPerPurchaseUnit: 1000000 },
      { label: 'g', baseMicrosPerPurchaseUnit: 1000 },
    ],
  },
];
const line = (quantityMicros: number, unitCostMinor: number, purchaseUnitLabel = 'kg') => ({
  inventoryItemId: 'beef',
  quantityMicros,
  unitCostMinor,
  purchaseUnitLabel,
});
const purchase = (
  id: string,
  date: string,
  cost: number,
  status: 'RECORDED' | 'CANCELLED' = 'RECORDED',
): DirectPurchase => ({
  id,
  shopId: 's',
  supplierId: null,
  supplierName: null,
  actorId: 'a',
  actorName: 'Ahmed',
  actorKind: 'ADMIN',
  createdAt: date,
  reference: null,
  note: null,
  status,
  totalMinor: cost,
  paidMinor: cost,
  outstandingMinor: 0,
  cancelledAt: null,
  cancelledByName: null,
  cancelReason: null,
  payments: [],
  lines: [
    {
      id: id + '-line',
      inventoryItemId: 'beef',
      itemName: 'Beef',
      unitLabel: 'kg',
      purchaseUnitLabel: 'g',
      baseMicrosPerPurchaseUnit: 1000,
      quantityMicros: 500000000,
      baseQuantityMicros: 500000,
      unitCostMinor: cost / 1000,
      baseUnitCostMinor: cost,
      totalMinor: cost / 2,
    },
  ],
});
describe('actual purchase presentation', () => {
  it('counts advanced filters once per category, including a complete or partial date range', () => {
    const defaults = { status: 'all', supplier: 'all', item: 'all', from: '', to: '' };
    expect(appliedPurchaseFilterCount(defaults)).toBe(0);
    expect(appliedPurchaseFilterCount({ ...defaults, from: '2026-12-01' })).toBe(1);
    expect(appliedPurchaseFilterCount({ ...defaults, from: '2026-12-01', to: '2026-12-26' })).toBe(
      1,
    );
    expect(
      appliedPurchaseFilterCount({
        status: 'due',
        supplier: 'vendor',
        item: 'beef',
        from: '2026-12-01',
        to: '2026-12-26',
      }),
    ).toBe(4);
  });
  it('calculates exact minor totals with per-line rounding and refuses unsafe results', () => {
    expect(calculateDirectPurchaseTotal([line(500000, 33000), line(1000000, 200)])).toBe(16700);
    expect(() =>
      calculateDirectPurchaseTotal([line(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)]),
    ).toThrow();
  });
  it('allows fully paid staff but rejects credit without owner/supplier and mixed units', () => {
    const draft = {
      supplierId: null,
      note: null,
      lines: [line(1000000, 30000)],
      paidAmountMinor: 10000,
      paidFrom: 'CASH' as const,
    };
    expect(validateDirectPurchase(draft, items, false)).toMatch(/owner/i);
    expect(validateDirectPurchase(draft, items, true)).toMatch(/supplier/i);
    expect(validateDirectPurchase({ ...draft, supplierId: 'supplier' }, items, true)).toBeNull();
    expect(validateDirectPurchase({ ...draft, paidAmountMinor: 30000 }, items, false)).toBeNull();
    expect(
      validateDirectPurchase({ ...draft, lines: [line(1000000, 30000, 'L')] }, items, true),
    ).toMatch(/unit/i);
    expect(
      validateDirectPurchase(
        {
          ...draft,
          lines: [line(1, 30000, 'g')],
          paidAmountMinor: 0,
          paidFrom: null,
          supplierId: 'supplier',
        },
        items,
        true,
      ),
    ).toMatch(/exact/i);
  });
  it('compares latest recorded prices in same base units, preserves cancelled in history', () => {
    const newest = purchase('new', '2026-12-26T10:00:00Z', 33000);
    const oldest = purchase('old', '2026-12-25T10:00:00Z', 30000);
    const cancelled = purchase('cancel', '2026-12-27T10:00:00Z', 99000, 'CANCELLED');
    const history = itemPurchaseHistory([oldest, cancelled, newest], 'beef');
    expect(history.map((x) => x.purchase.id)).toEqual(['cancel', 'new', 'old']);
    expect(itemPriceChange(history)).toMatchObject({
      latest: 33000,
      previous: 30000,
      percentage: 10,
    });
    expect(paymentLabel({ ...newest, legacy: true, paidMinor: null, outstandingMinor: null })).toBe(
      'Payment unknown',
    );
    expect(paymentLabel({ ...newest, paidMinor: 100, outstandingMinor: 200 })).toBe(
      'Partially paid',
    );
  });
});

it('renders legacy unknown payment without the paid success state in purchase detail', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const { DirectPurchaseDetail } = await import('./DirectPurchaseDetail');
  const props = {
    owner: true,
    pending: false,
    error: null,
    onPay: () => {},
    onCancel: () => {},
    onReturn: () => {},
    onResetError: () => {},
  };
  const original = purchase('legacy', '2026-12-26T10:00:00Z', 100);
  const legacy = {
    ...original,
    legacy: true,
    paymentKnown: false,
    paidMinor: null,
    outstandingMinor: null,
  };
  const html = renderToStaticMarkup(
    createElement(DirectPurchaseDetail, { ...props, purchase: legacy }),
  );
  expect(html).toContain('Payment unknown');
  expect(html).not.toContain('direct-status is-paid');
});
it('leaves equal purchase prices neutral instead of claiming a decrease', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const { ItemPurchaseHistoryList } = await import('./DirectItemPurchaseHistory');
  const row = purchase('new', '2026-12-26T10:00:00Z', 30000);
  const older = purchase('old', '2026-12-25T10:00:00Z', 30000);
  const html = renderToStaticMarkup(
    createElement(ItemPurchaseHistoryList, {
      purchases: [row, older],
      itemId: 'beef',
      onSelectPurchase: () => {},
    }),
  );
  expect(html).toContain('0%');
  expect(html).not.toContain('direct-price-decrease');
  expect(html).not.toContain('direct-price-increase');
});
it('allocates cumulative return cents exactly and reduces debt before requiring a refund', () => {
  const p = purchase('r', '2026-12-26T10:00:00Z', 100);
  const line = {
    ...p.lines[0]!,
    quantityMicros: 1000000,
    unitCostMinor: 101,
    returnedQuantityMicros: 500000,
    totalMinor: 101,
  };
  const record = {
    ...p,
    lines: [line],
    totalMinor: 101,
    returnedMinor: 51,
    paidMinor: 20,
    outstandingMinor: 30,
  };
  expect(calculateDirectReturn(record, [{ lineId: line.id, quantityMicros: 500000 }])).toEqual({
    returnMinor: 50,
    refundMinor: 20,
  });
  expect(() =>
    calculateDirectReturn(record, [{ lineId: line.id, quantityMicros: 500001 }]),
  ).toThrow();
});

it('returns exact-total cents cumulatively without changing historic unit-price allocation', () => {
  const p = purchase('exact', '2026-12-26T10:00:00Z', 10000);
  const l = { ...p.lines[0]!, quantityMicros: 3000000, unitCostMinor: 3333, totalMinor: 10000 };
  const returns = [0, 1000000, 2000000].map(
    (previous) =>
      calculateDirectReturn(
        {
          ...p,
          lines: [{ ...l, returnedQuantityMicros: previous }],
          totalMinor: 10000,
          paidMinor: 10000,
          outstandingMinor: 0,
        },
        [{ lineId: l.id, quantityMicros: 1000000 }],
      ).returnMinor,
  );
  expect(returns).toEqual([3333, 3334, 3333]);
  expect(returns.reduce((a, b) => a + b, 0)).toBe(10000);
});
