import type { OrderSnapshot } from '@tux/domain';
import type { CustomerReceiptOrder } from './customerReceipt';

import { LEGACY_DELIVERY_LOGO, LEGACY_TUX_LOGO, MENU_QR } from './receiptAssets';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function currency(value: number | bigint): string {
  const minor = BigInt(value);
  const absolute = minor < 0n ? -minor : minor;
  return `${minor < 0n ? '-' : ''}E£${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

function formatBasisPointsPercent(basisPoints: number): string {
  const wholePercent = Math.floor(basisPoints / 100);
  const fractional = basisPoints % 100;
  if (fractional === 0) return `${wholePercent}%`;
  return `${wholePercent}.${String(fractional).padStart(2, '0').replace(/0$/, '')}%`;
}

const cairoDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const cairoTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// Keep each numeric cell on one line. The conservative 0.65em character estimate
// shrinks only unusually long values; normal amounts use the legacy-sized type.
function numericCell(
  className: string,
  value: string,
  availableWidthMm: number,
  baseFontPt: number,
): string {
  const fittingFontPt =
    Math.floor((((availableWidthMm * 72) / 25.4 - 0.5) / (value.length * 0.65)) * 10) / 10;
  const style = fittingFontPt < baseFontPt ? ` style="font-size:${fittingFontPt}pt"` : '';
  return `<div class="td ${className}"${style}>${escapeHtml(value)}</div>`;
}

function tableRow(
  item: string,
  quantity: bigint,
  price: string,
  total: string,
  narrow: boolean,
  extra = false,
): string {
  const [quantityWidth, priceWidth, totalWidth] = narrow
    ? ([6, 13, 14] as const)
    : ([7, 17, 18] as const);
  const baseFont = narrow ? 7 : 9;
  return `<div class="tr">
    <div class="td c-item${extra ? ' extra' : ''}">${escapeHtml(item)}</div>
    ${numericCell('c-qty', String(quantity), quantityWidth, baseFont)}
    ${numericCell('c-price', price, priceWidth, baseFont)}
    ${numericCell('c-total', total, totalWidth, baseFont)}
  </div>`;
}

function totalRow(label: string, value: string, total = false): string {
  return `<div class="row${total ? ' total' : ''}"><div>${escapeHtml(label)}</div><div>${escapeHtml(value)}</div></div>`;
}

function noteBlock(label: string, note: string | null): string {
  return note?.trim()
    ? `<div class="note"><div class="label">${escapeHtml(label)}</div><div class="body">${escapeHtml(note)}</div></div>`
    : '';
}

export interface ReceiptRenderOptions {
  readonly paperWidthMm?: 58 | 80;
  /** Screen-only, responsive presentation; POS thermal layouts remain unchanged. */
  readonly presentation?: 'digital';
}

export function renderOrderReceiptHtml(
  order: OrderSnapshot | CustomerReceiptOrder,
  options: ReceiptRenderOptions = {},
): string {
  const receiptSnapshot = order.receiptSnapshot;
  const orderLabel =
    order.displayOrderLabel ?? order.onlineOrderNumber ?? `#${order.displayOrderNo}`;
  const paperWidthMm = options.paperWidthMm === 58 ? 58 : 80;
  const narrow = paperWidthMm === 58;
  const shopDisplayName = receiptSnapshot?.shopDisplayName;
  const configuredShopName =
    shopDisplayName && !['TUX', 'TUX — Burger Truck'].includes(shopDisplayName)
      ? `<div class="meta address">${escapeHtml(shopDisplayName)}</div>`
      : '';
  const address = receiptSnapshot?.address;
  const receiptIdentity = [address, receiptSnapshot?.contactPhone]
    .filter((value): value is string => !!value)
    .map((value) => `<div class="meta address">${escapeHtml(value)}</div>`)
    .join('');
  const configuredFooter = receiptSnapshot?.footer
    ? `<div>${escapeHtml(receiptSnapshot.footer)}</div>`
    : '';

  const itemRows = order.items
    .map((item) => {
      const quantity = BigInt(item.quantity);
      const base = tableRow(
        item.productName,
        quantity,
        currency(item.unitPriceMinor),
        currency(BigInt(item.unitPriceMinor) * quantity),
        narrow,
      );
      // Each combo snapshot entry is already one included beverage for one purchased combo.
      // Group repeated beverage IDs without multiplying by the parent quantity a second time.
      const included = new Map<string, { label: string; quantity: bigint }>();
      for (const beverage of item.comboBeverages) {
        const existing = included.get(beverage.productId);
        included.set(beverage.productId, {
          label: beverage.label,
          quantity: (existing?.quantity ?? 0n) + 1n,
        });
      }
      const drinks = Array.from(included.values(), (drink) =>
        tableRow(`+ ${drink.label}`, drink.quantity, 'Included', 'Included', narrow, true),
      ).join('');
      const extras = item.modifiers
        .map((modifier) => {
          const extraQuantity = quantity * BigInt(modifier.quantity);
          return tableRow(
            `+ ${modifier.label}`,
            extraQuantity,
            currency(modifier.unitPriceMinor),
            currency(BigInt(modifier.unitPriceMinor) * extraQuantity),
            narrow,
            true,
          );
        })
        .join('');
      const without = (item.removedIngredients ?? [])
        .map(
          (entry) =>
            `<div class="note ingredient-without"><div class="body"><strong>Without ${escapeHtml(entry.label)}</strong></div></div>`,
        )
        .join('');
      return base + drinks + extras + without + noteBlock('Item Note', item.itemNote);
    })
    .join('');

  const deliveryInfo =
    order.fulfillment.behavior === 'DELIVERY'
      ? `<div class="cust">
        <div class="meta"><strong>Customer:</strong> ${escapeHtml(order.fulfillment.delivery.customerName)}</div>
        <div class="meta"><strong>Phone:</strong> ${escapeHtml(order.fulfillment.delivery.normalizedPhone)}</div>
        <div class="meta"><strong>Address:</strong> ${escapeHtml(order.fulfillment.delivery.address)}</div>
        <div class="meta"><strong>Zone:</strong> ${escapeHtml(order.fulfillment.delivery.zoneLabel)}</div>
      </div>`
      : order.onlineCustomer
        ? `<div class="cust"><div class="meta"><strong>Customer:</strong> ${escapeHtml(order.onlineCustomer.name)}</div><div class="meta"><strong>Phone:</strong> ${escapeHtml(order.onlineCustomer.normalizedPhone)}</div></div>`
        : '';
  const pendingPayment =
    order.onlinePaymentIntent !== undefined && order.onlinePaymentSettlement === undefined;
  const paymentLabel = pendingPayment
    ? 'Awaiting collection'
    : order.payments.length > 1
      ? 'Split'
      : (order.payments[0]?.method.label ?? '—');
  const requestedPaymentRows = pendingPayment
    ? order
        .onlinePaymentIntent!.paymentAllocations.map((part) =>
          totalRow(
            part.method === 'CASH' ? 'Cash' : 'InstaPay',
            currency(BigInt(part.amountMinor)),
          ),
        )
        .join('')
    : '';
  const paymentRows = order.payments
    .map((payment) => totalRow(payment.method.label, currency(payment.allocatedMinor)))
    .join('');
  const cash = order.payments.filter(
    (payment) => payment.receivedMinor !== null && payment.changeMinor !== null,
  );
  const cashReceived = cash.reduce((sum, payment) => sum + BigInt(payment.receivedMinor ?? 0), 0n);
  const cashChange = cash.reduce((sum, payment) => sum + BigInt(payment.changeMinor ?? 0), 0n);
  const cashRows = cash.length
    ? totalRow('Cash Received', currency(cashReceived)) + totalRow('Change', currency(cashChange))
    : '';
  const serviceChargeBps = order.checkoutSnapshot?.serviceChargeBps ?? 0;
  const taxBps = order.checkoutSnapshot?.taxBps ?? 0;
  const serviceCharge = order.serviceChargeMinor ?? order.checkoutSnapshot?.serviceChargeMinor;
  const tax = order.taxMinor ?? order.checkoutSnapshot?.taxMinor;
  // Display only actual immutable amounts, including legacy nonzero charges with no percentage snapshot.
  const chargeRow = (label: string, rate: number, amount: number | undefined) =>
    amount !== undefined && amount !== 0
      ? totalRow(
          rate > 0 ? `${label} (${formatBasisPointsPercent(rate)})` : label,
          currency(amount),
        )
      : '';
  const orderDate = new Date(order.createdAt);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Customer Receipt</title>
<style>
  @page { margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .receipt {
    width: ${paperWidthMm}mm;
    padding: 4mm 4mm 2mm;
    font: ${narrow ? '9pt' : '11pt'}/1.35 "Segoe UI", Arial, sans-serif;
    color: #000;
    background: #fff;
    overflow-wrap: anywhere;
  }
  .brand img {
    display: block;
    margin: 0 auto 1mm;
    width: 68%;
    height: auto;
    object-fit: contain;
  }
  .title { font-weight: 700; text-align: center; font-size: ${narrow ? '11pt' : '13pt'}; margin: 1mm 0 .5mm; }
  .meta.address { text-align: center; }
  .meta { text-align: left; font-size: 9pt; color: #000; }
  .time { display: inline-block; }
  .sep { border-top: 1px dashed #000; margin: 2mm 0; }
  .note { margin: 1mm 0 2mm; padding: 1.5mm; border: 1px dashed #666; border-radius: 4px; background: #fff; }
  .note .label { font-weight: 700; font-size: 9pt; margin-bottom: 1mm; }
  .note .body { font-size: ${narrow ? '9pt' : '10pt'}; white-space: pre-wrap; }
  .table { display: grid; grid-auto-rows: auto; row-gap: 1mm; }
  .thead, .tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) ${narrow ? '6mm 13mm 14mm' : '7mm 17mm 18mm'};
    column-gap: ${narrow ? '1mm' : '2mm'};
    align-items: end;
  }
  .thead { font-weight: 700; font-size: ${narrow ? '8pt' : '10pt'}; border-bottom: 1px dashed #000; padding-bottom: 1mm; }
  .tr { border-bottom: 1px dashed #666; padding-bottom: 1mm; break-inside: avoid; }
  .c-qty, .c-price, .c-total { text-align: right; font-size: ${narrow ? '7pt' : '9pt'}; font-variant-numeric: tabular-nums; min-width: 0; white-space: nowrap; overflow-wrap: normal; }
  .c-item { word-break: break-word; min-width: 0; }
  .extra { font-size: ${narrow ? '8pt' : '10pt'}; }
  .totals { display: grid; gap: 1mm; margin-top: 1mm; }
  .totals .row { display: flex; justify-content: space-between; gap: 4mm; font-weight: 600; }
  .totals .row > div:last-child { text-align: right; }${
    narrow && options.presentation !== 'digital'
      ? `
  /* Narrow thermal totals may stack, but never split a monetary value. */
  .totals .row { flex-wrap: wrap; row-gap: 1mm; align-items: baseline; }
  .totals .row > div:last-child { flex: 0 0 auto; margin-inline-start: auto; white-space: nowrap; }
`
      : ''
  }
  .total { font-size: ${narrow ? '12pt' : '13pt'}; font-weight: 900; }
  .footer { margin-top: 2mm; break-inside: avoid; }
  .thanks { text-align: center; font-size: 9pt; margin-bottom: 6mm; white-space: pre-line; }
  .logos { display: flex; justify-content: space-between; align-items: center; gap: 3mm; }
  .logos img { display: block; object-fit: contain; height: auto; min-width: 0; }
  .logos img.menu { width: 42%; image-rendering: pixelated; }
  .logos img.delivery { width: 52%; }
  @media screen { body { background: #f6f6f6; } .receipt { box-shadow: 0 0 6px rgba(0,0,0,.12); margin: 8px auto; } }
  @media print { .receipt { box-shadow: none; margin: 0; } }${
    options.presentation === 'digital'
      ? `
  /* Digital receipt preview */
  @media screen {
    body { background: #f6f6f6; }
    .ingredient-without { color: #b02027; }
    .receipt {
      width: calc(100% - 12px);
      max-width: 420px;
      padding: 14px;
      margin: 6px auto;
      font: 14px/1.45 "Segoe UI", Arial, sans-serif;
    }
    .brand img { width: min(48%, 142px); margin-bottom: 6px; }
    .title { font-size: 17px; }
    .meta { font-size: 13px; }
    .thead, .tr {
      grid-template-columns: minmax(0, 1fr) 24px minmax(54px, 25%) minmax(54px, 26%);
      column-gap: 6px;
      align-items: start;
    }
    .thead, .tr, .extra { font-size: 13px; }
    .c-qty, .c-price, .c-total {
      font-size: 13px;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .total { font-size: 17px; }
    .totals .row { gap: 12px; }
    .totals .row > div { min-width: 0; overflow-wrap: anywhere; }
    .thanks { font-size: 13px; margin-bottom: 16px; }
    .logos { max-width: 310px; margin: 0 auto; }
  }
  @media screen and (max-width: 310px) {
    .receipt { padding: 10px; font-size: 13px; }
    .thead, .tr { grid-template-columns: minmax(0, 1fr) 20px minmax(48px, 25%) minmax(48px, 26%); column-gap: 4px; }
    .thead, .tr, .extra, .c-qty, .c-price, .c-total, .meta { font-size: 12px; }
  }`
      : ''
  }
</style>
</head>
<body>
  <div class="receipt">
    <div class="brand"><img src="${LEGACY_TUX_LOGO}" alt="TUX logo"></div>
    <div class="title">TUX — Burger Truck</div>
    ${configuredShopName}${receiptIdentity}
    <div class="meta">Order No: <strong>${escapeHtml(orderLabel)}</strong></div>
    <div class="meta">Order Date: <strong>${cairoDate.format(orderDate)}</strong> <span class="time">• Time: <strong>${cairoTime.format(orderDate)}</strong></span></div>
    <div class="meta">Worker: ${escapeHtml(order.operatorName)} • Payment: ${escapeHtml(paymentLabel)} • Type: ${escapeHtml(order.fulfillment.orderTypeLabel)}</div>
    ${noteBlock('Order Note', order.orderNote)}
    ${deliveryInfo}
    <div class="sep"></div>
    <div class="table">
      <div class="thead">
        <div class="th c-item">Item</div><div class="th c-qty">Qty</div><div class="th c-price">Price</div><div class="th c-total">Total</div>
      </div>
      ${itemRows}
    </div>
    <div class="sep"></div>
    <div class="totals">
      ${totalRow('Items Subtotal', currency(order.itemsSubtotalMinor))}
      ${order.deliveryFeeMinor !== 0 ? totalRow('Delivery Fee', currency(order.deliveryFeeMinor)) : ''}
      ${order.discountMinor !== 0 ? totalRow('Discount', currency(-BigInt(order.discountMinor))) : ''}
      ${chargeRow('Service charge', serviceChargeBps, serviceCharge)}
      ${chargeRow('Tax', taxBps, tax)}
      ${totalRow('TOTAL', currency(order.totalMinor), true)}
      ${requestedPaymentRows ? totalRow('Requested payment (unpaid)', '') + requestedPaymentRows : ''}
      ${paymentRows ? totalRow('Paid by', '') + paymentRows : ''}
      ${cashRows}
    </div>
    <div class="footer">
      <div class="thanks">Thank you for choosing TUX
See you soon${configuredFooter}</div>
      <div class="logos">
        <img class="menu" src="${MENU_QR}" alt="Menu QR">
        <img class="delivery" src="${LEGACY_DELIVERY_LOGO}" alt="Delivery">
      </div>
    </div>
  </div>
</body>
</html>`;
}
