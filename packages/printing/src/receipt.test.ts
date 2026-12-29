/// <reference types="node" />
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  instant,
  moneyMinor,
  parseEntityId,
  type BusinessDayId,
  type DeliveryZoneId,
  type ModifierId,
  type OrderId,
  type OrderItemId,
  type OrderSnapshot,
  type OrderTypeId,
  type PaymentId,
  type PaymentMethodId,
  type ProductId,
  type ShopId,
  type WorkerId,
} from '@tux/domain';
import { renderOrderReceiptHtml } from './receipt';

const order: OrderSnapshot = {
  id: parseEntityId<OrderId>('10000000-0000-4000-8000-000000000001'),
  shopId: parseEntityId<ShopId>('20000000-0000-4000-8000-000000000001'),
  businessDayId: parseEntityId<BusinessDayId>('30000000-0000-4000-8000-000000000001'),
  displayOrderNo: 42,
  idempotencyKey: 'test-intent',
  status: 'ACTIVE',
  source: 'POS',
  operatorWorkerId: parseEntityId<WorkerId>('40000000-0000-4000-8000-000000000001'),
  operatorName: 'A&B <Operator>',
  createdAt: instant('2026-08-18T09:30:00.000Z'),
  fulfillment: {
    orderTypeId: parseEntityId<OrderTypeId>('50000000-0000-4000-8000-000000000001'),
    orderTypeLabel: 'Take Away',
    behavior: 'TAKE_AWAY',
    delivery: null,
  },
  items: [
    {
      id: parseEntityId<OrderItemId>('60000000-0000-4000-8000-000000000001'),
      productId: parseEntityId<ProductId>('70000000-0000-4000-8000-000000000001'),
      productName: 'Burger <Special>',
      unitPriceMinor: moneyMinor(12_550),
      quantity: 1,
      modifiers: [],
      comboBeverages: [],
      itemNote: 'No & onions',
    },
  ],
  orderNote: 'Counter > pickup',
  itemsSubtotalMinor: moneyMinor(12_550),
  discountMinor: moneyMinor(550),
  deliveryFeeMinor: moneyMinor(0),
  totalMinor: moneyMinor(12_000),
  payments: [
    {
      id: parseEntityId<PaymentId>('80000000-0000-4000-8000-000000000001'),
      method: {
        id: parseEntityId<PaymentMethodId>('90000000-0000-4000-8000-000000000001'),
        label: 'Cash',
        logicType: 'CASH',
      },
      allocatedMinor: moneyMinor(12_000),
      receivedMinor: moneyMinor(20_000),
      changeMinor: moneyMinor(8_000),
    },
  ],
};

describe('renderOrderReceiptHtml', () => {
  it('renders immutable order, payment and operator snapshots with exact money', () => {
    const html = renderOrderReceiptHtml(order);
    expect(html).toContain('Order No: <strong>#42</strong>');
    expect(html).toContain('TUX — Burger Truck');
    expect(html).not.toContain('El-Saada St – Zahraa El-Maadi');
    expect(html).toContain('Order Date: <strong>18/08/2026</strong>');
    expect(html).toContain('Time: <strong>12:30</strong>');
    expect(html).toContain('>Qty</div>');
    expect(html).toContain('>Price</div>');
    expect(html).toContain('>Total</div>');
    expect(html).toContain('125.50');
    expect(html).toContain('<div>TOTAL</div><div>E£120.00</div>');
    expect(html).toContain('120.00');
    expect(html).toContain('<div>Cash Received</div><div>E£200.00</div>');
    expect(html).toContain('<div>Change</div><div>E£80.00</div>');
    expect(html).not.toContain(order.id);
    expect(html).not.toContain('Saved locally before printing');
    expect(html).toContain('Thank you for choosing TUX\nSee you soon');
    expect(html).toContain('alt="Menu QR"');
    expect(html).toContain('alt="Delivery"');
  });

  it('escapes order-controlled text before placing it into receipt HTML', () => {
    const html = renderOrderReceiptHtml(order);
    expect(html).toContain('A&amp;B &lt;Operator&gt;');
    expect(html).toContain('Burger &lt;Special&gt;');
    expect(html).toContain('No &amp; onions');
    expect(html).toContain('Counter &gt; pickup');
    expect(html).not.toContain('<Operator>');
  });
});

it('renders actual per-unit extras and per-combo included drinks without multiplying included drinks again', () => {
  const item = order.items[0]!;
  const html = renderOrderReceiptHtml({
    ...order,
    items: [
      {
        ...item,
        quantity: 2,
        modifiers: [
          {
            modifierId: parseEntityId<ModifierId>('90000000-0000-4000-8000-000000000001'),
            label: 'Extra cheese',
            quantity: 2,
            unitPriceMinor: moneyMinor(1500),
          },
        ],
        comboBeverages: [
          { productId: item.productId, label: 'Cola' },
          { productId: item.productId, label: 'Cola' },
        ],
      },
    ],
    itemsSubtotalMinor: moneyMinor(31100),
    totalMinor: moneyMinor(31100),
    discountMinor: moneyMinor(0),
  });
  expect(html).toMatch(
    /\+ Extra cheese<\/div>\s*<div class="td c-qty">4<\/div>\s*<div class="td c-price">E£15.00<\/div>\s*<div class="td c-total">E£60.00<\/div>/,
  );
  expect(html).toMatch(
    /\+ Cola<\/div>\s*<div class="td c-qty">2<\/div>\s*<div class="td c-price">Included<\/div>\s*<div class="td c-total">Included<\/div>/,
  );
  expect(html).toContain('<div>TOTAL</div><div>E£311.00</div>');
});

it('renders delivery identity and split payments with actual stored totals and no technical IDs', () => {
  const html = renderOrderReceiptHtml(
    {
      ...order,
      fulfillment: {
        ...order.fulfillment,
        behavior: 'DELIVERY',
        orderTypeLabel: 'Delivery',
        delivery: {
          customerContactId: null,
          customerName: 'Customer <Test>',
          normalizedPhone: '+201000000000',
          address: 'Road & gate',
          zoneId: parseEntityId<DeliveryZoneId>('90000000-0000-4000-8000-000000000001'),
          zoneLabel: 'Maadi',
          configuredFeeMinor: moneyMinor(2500),
          finalFeeMinor: moneyMinor(2500),
        },
      },
      deliveryFeeMinor: moneyMinor(2500),
      totalMinor: moneyMinor(14500),
      payments: [
        {
          ...order.payments[0]!,
          method: { ...order.payments[0]!.method, logicType: 'CASH' },
          allocatedMinor: moneyMinor(4500),
          receivedMinor: moneyMinor(5000),
          changeMinor: moneyMinor(500),
        },
        {
          ...order.payments[0]!,
          method: { ...order.payments[0]!.method, label: 'InstaPay', logicType: 'DIGITAL' },
          allocatedMinor: moneyMinor(10000),
          receivedMinor: null,
          changeMinor: null,
        },
      ],
    },
    { paperWidthMm: 58 },
  );
  expect(html).toContain('Customer:</strong> Customer &lt;Test&gt;');
  expect(html).toContain('Phone:</strong> +201000000000');
  expect(html).toContain('Address:</strong> Road &amp; gate');
  expect(html).toContain('Zone:</strong> Maadi');
  expect(html).toContain('Payment: Split');
  expect(html).toContain('<div>Delivery Fee</div><div>E£25.00</div>');
  expect(html).toContain('<div>TOTAL</div><div>E£145.00</div>');
  expect(html).toContain('<div>Cash</div><div>E£45.00</div>');
  expect(html).toContain('<div>InstaPay</div><div>E£100.00</div>');
  expect(html).toContain('<div>Cash Received</div><div>E£50.00</div>');
  expect(html).toContain('<div>Change</div><div>E£5.00</div>');
  expect(html).toContain('width: 58mm;');
  expect(html).not.toContain(order.id);
});

it('embeds the exact legacy brand and delivery JPEG bytes plus the verified replacement QR offline', () => {
  const html = renderOrderReceiptHtml(order);
  const assets = [...html.matchAll(/src="data:image\/(?:jpeg|png);base64,([^" ]+)"/g)];
  expect(assets).toHaveLength(3);
  expect(
    assets.map((match) =>
      createHash('sha256').update(Buffer.from(match[1]!, 'base64')).digest('hex'),
    ),
  ).toEqual([
    'c647b488629a1d1c04507bb84f8352aca1e1990a9bcf0ec21eda240db3a6c550',
    '8f5ab7a19e8877ecf02d341114fb1fa7536dd55b45d6bbd5273a5025ad324926',
    'eab21ec7dfa8cdcca21a03be7c4ee294ca19fe0e2e5ea89c551832d70c2253ee',
  ]);
  expect(html).not.toMatch(/<img[^>]*src="https?:/);
});

it('keeps long numeric price, total and quantity values complete on narrow receipts', () => {
  const html = renderOrderReceiptHtml(
    {
      ...order,
      items: [{ ...order.items[0]!, quantity: 1234, unitPriceMinor: moneyMinor(123456789) }],
      itemsSubtotalMinor: moneyMinor(152345677626),
      totalMinor: moneyMinor(152345677626),
      payments: [],
    },
    { paperWidthMm: 58 },
  );
  expect(html).toContain('white-space: nowrap; overflow-wrap: normal;');
  expect(html).toMatch(/class="td c-qty" style="font-size:[\d.]+pt">1234<\/div>/);
  expect(html).toMatch(/class="td c-price" style="font-size:[\d.]+pt">E£1234567.89<\/div>/);
  expect(html).toMatch(/class="td c-total" style="font-size:[\d.]+pt">E£1523456776.26<\/div>/);
  expect(html).toContain('<div>TOTAL</div><div>E£1523456776.26</div>');
});

it('prints a modern online acceptance as unpaid with its ON reference and requested split', () => {
  const html = renderOrderReceiptHtml({
    ...order,
    source: 'ONLINE',
    onlineOrderNumber: 'ON-9',
    displayOrderLabel: 'ON-9',
    payments: [],
    onlineCustomer: { name: 'QA contact', normalizedPhone: '01012345678' },
    onlinePaymentIntent: {
      requestedTotalMinor: 12000,
      paymentPreference: 'MIXED',
      paymentAllocations: [
        { method: 'CASH', amountMinor: 4001 },
        { method: 'INSTAPAY', amountMinor: 7999 },
      ],
    },
  });
  expect(html).toContain('ON-9');
  expect(html).toContain('Requested payment (unpaid)');
  expect(html).toContain('Awaiting collection');
  expect(html).not.toContain('Paid by');
  expect(html).not.toContain('Cash Received');
});

it('allows narrow thermal total rows to wrap as whole label and amount units only', () => {
  const narrow = renderOrderReceiptHtml(order, { paperWidthMm: 58 });
  const wide = renderOrderReceiptHtml(order, { paperWidthMm: 80 });
  const digital = renderOrderReceiptHtml(order, { paperWidthMm: 58, presentation: 'digital' });
  const rowRule = '.totals .row { flex-wrap: wrap; row-gap: 1mm; align-items: baseline; }';
  const valueRule =
    '.totals .row > div:last-child { flex: 0 0 auto; margin-inline-start: auto; white-space: nowrap; }';
  expect(narrow).toContain(rowRule);
  expect(narrow).toContain(valueRule);
  for (const html of [wide, digital]) {
    expect(html).not.toContain(rowRule);
    expect(html).not.toContain(valueRule);
  }
  expect(narrow).toContain('<div>TOTAL</div><div>E£120.00</div>');
});
