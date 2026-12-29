import { describe, expect, it } from 'vitest';
import { parseCustomerReceipt, renderOrderReceiptHtml } from './index';

const raw = {
  schemaVersion: 1,
  orderNumber: 'ON-4',
  status: 'ACTIVE',
  order: {
    displayOrderLabel: 'ON-4',
    operatorName: 'Worker',
    createdAt: '2026-12-28T15:00:00Z',
    fulfillment: { behavior: 'TAKE_AWAY', orderTypeLabel: 'Pickup', delivery: null },
    onlineCustomer: { name: '<img src=x>', normalizedPhone: '01012345678' },
    items: [
      {
        productName: 'Double',
        unitPriceMinor: 16000,
        quantity: 1,
        modifiers: [],
        comboBeverages: [],
        itemNote: null,
      },
    ],
    itemsSubtotalMinor: 16000,
    discountMinor: 0,
    deliveryFeeMinor: 0,
    totalMinor: 16000,
    orderNote: null,
    payments: [],
    onlinePaymentIntent: {
      paymentAllocations: [
        { method: 'CASH', amountMinor: 10000 },
        { method: 'INSTAPAY', amountMinor: 6000 },
      ],
    },
  },
};
describe('customer receipt contract', () => {
  it('displays immutable label-only removal and escapes HTML in digital and thermal receipts', () => {
    const item = { ...raw.order.items[0]!, removedIngredients: [{ label: 'Onion <b>' }] };
    const { order } = parseCustomerReceipt(
      { ...raw, order: { ...raw.order, items: [item] } },
      'ON-4',
    );
    for (const html of [
      renderOrderReceiptHtml(order, { paperWidthMm: 58 }),
      renderOrderReceiptHtml(order, { presentation: 'digital' }),
    ]) {
      expect(html).toContain('Without Onion &lt;b&gt;');
      expect(html).not.toContain('Without Onion <b>');
    }
    expect(() =>
      parseCustomerReceipt(
        {
          ...raw,
          order: {
            ...raw.order,
            items: [
              { ...item, removedIngredients: [{ label: 'Onion', inventoryItemId: 'private' }] },
            ],
          },
        },
        'ON-4',
      ),
    ).toThrow();
  });
  it('renders the same thermal receipt with uncollected amounts clearly unpaid', () => {
    const { order } = parseCustomerReceipt(raw, 'ON-4');
    const html = renderOrderReceiptHtml(order, { paperWidthMm: 58 });
    expect(html).toContain('Awaiting collection');
    expect(html).toContain('Requested payment (unpaid)');
    expect(html).not.toContain('Paid by');
    expect(html).toContain('width: 58mm');
    expect(html).toContain('alt="Menu QR"');
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).not.toContain('<img src=x>');
  });
  it('uses the same receipt content and assets in the responsive digital presentation without modifying thermal output', () => {
    const { order } = parseCustomerReceipt(raw, 'ON-4');
    const printed = renderOrderReceiptHtml(order, { paperWidthMm: 80 });
    const digital = renderOrderReceiptHtml(order, { presentation: 'digital' });
    expect(digital).toContain('/* Digital receipt preview */');
    expect(digital).toContain('max-width: 420px;');
    expect(digital.split('<body>')[1]).toBe(printed.split('<body>')[1]);
    expect(printed).not.toContain('/* Digital receipt preview */');
    expect(printed).toContain('width: 80mm;');
    expect(renderOrderReceiptHtml(order, { paperWidthMm: 58 })).toContain('width: 58mm;');
  });
  it('refuses incorrect identity, status, arithmetic, unpaid/paid ambiguity', () => {
    expect(() => parseCustomerReceipt(raw, 'ON-5')).toThrow();
    expect(() => parseCustomerReceipt({ ...raw, status: 'CANCELLED' }, 'ON-4')).toThrow();
    expect(() =>
      parseCustomerReceipt({ ...raw, order: { ...raw.order, totalMinor: 0 } }, 'ON-4'),
    ).toThrow();
    expect(() =>
      parseCustomerReceipt(
        {
          ...raw,
          order: {
            ...raw.order,
            payments: [
              {
                method: { label: 'Cash' },
                allocatedMinor: 16000,
                receivedMinor: null,
                changeMinor: null,
              },
            ],
          },
        },
        'ON-4',
      ),
    ).toThrow();
  });
  it('shows verified paid settlement rather than requested split', () => {
    const { order } = parseCustomerReceipt(
      {
        ...raw,
        status: 'DONE',
        order: {
          ...raw.order,
          onlinePaymentIntent: undefined,
          payments: [
            {
              method: { label: 'Cash' },
              allocatedMinor: 16000,
              receivedMinor: 20000,
              changeMinor: 4000,
            },
          ],
        },
      },
      'ON-4',
    );
    const html = renderOrderReceiptHtml(order);
    expect(html).toContain('Paid by');
    expect(html).toContain('E£40.00');
    expect(html).not.toContain('Requested payment (unpaid)');
  });
});
