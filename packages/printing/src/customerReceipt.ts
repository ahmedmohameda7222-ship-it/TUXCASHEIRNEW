/** Customer-facing projection only. Never return the private canonical snapshot. */
export interface CustomerReceiptOrder {
  readonly displayOrderLabel: string;
  readonly displayOrderNo?: number;
  readonly onlineOrderNumber?: string;
  readonly operatorName: string;
  readonly createdAt: string;
  readonly fulfillment:
    | {
        readonly behavior: 'TAKE_AWAY' | 'DINE_IN' | 'OTHER';
        readonly orderTypeLabel: string;
        readonly delivery: null;
      }
    | {
        readonly behavior: 'DELIVERY';
        readonly orderTypeLabel: string;
        readonly delivery: {
          readonly customerName: string;
          readonly normalizedPhone: string;
          readonly address: string;
          readonly zoneLabel: string;
        };
      };
  readonly onlineCustomer?: { readonly name: string; readonly normalizedPhone: string };
  readonly receiptSnapshot?: {
    readonly shopDisplayName: string;
    readonly address: string | null;
    readonly contactPhone: string | null;
    readonly footer: string | null;
  };
  readonly items: readonly {
    readonly productName: string;
    readonly quantity: number;
    readonly unitPriceMinor: number;
    readonly itemNote: string | null;
    readonly removedIngredients?: readonly { readonly label: string }[];
    readonly modifiers: readonly {
      readonly label: string;
      readonly quantity: number;
      readonly unitPriceMinor: number;
    }[];
    readonly comboBeverages: readonly { readonly productId: string; readonly label: string }[];
  }[];
  readonly orderNote: string | null;
  readonly itemsSubtotalMinor: number;
  readonly deliveryFeeMinor: number;
  readonly discountMinor: number;
  readonly serviceChargeMinor?: number;
  readonly taxMinor?: number;
  readonly checkoutSnapshot?: {
    readonly serviceChargeBps: number;
    readonly taxBps: number;
    readonly serviceChargeMinor?: number;
    readonly taxMinor?: number;
  };
  readonly totalMinor: number;
  readonly payments: readonly {
    readonly method: { readonly label: string };
    readonly allocatedMinor: number;
    readonly receivedMinor: number | null;
    readonly changeMinor: number | null;
  }[];
  readonly onlinePaymentIntent?: {
    readonly paymentAllocations: readonly {
      readonly method: 'CASH' | 'INSTAPAY';
      readonly amountMinor: number;
    }[];
  };
  readonly onlinePaymentSettlement?: unknown;
}

function fail(): never {
  throw new Error('Invalid customer receipt.');
}
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail();
  return v as Record<string, unknown>;
}
function string(v: unknown): string {
  if (typeof v !== 'string') fail();
  return v;
}
function optionalString(v: unknown): string | null {
  return v == null ? null : string(v);
}
function amount(v: unknown, min = 0): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min) fail();
  return v;
}
function list<T>(v: unknown, parse: (x: unknown) => T): T[] {
  if (!Array.isArray(v)) fail();
  return v.map(parse);
}
function sum(v: number[]): bigint {
  return v.reduce((a, b) => a + BigInt(b), 0n);
}

export function parseCustomerReceipt(
  raw: unknown,
  number: string,
): { order: CustomerReceiptOrder; status: 'ACTIVE' | 'DONE' } {
  const data = record(raw);
  if (
    data.schemaVersion !== 1 ||
    data.orderNumber !== number ||
    !/^ON-[1-9][0-9]*$/.test(number) ||
    (data.status !== 'ACTIVE' && data.status !== 'DONE')
  )
    fail();
  const o = record(data.order);
  if (o.displayOrderLabel !== number) fail();
  const createdAt = string(o.createdAt);
  if (!Number.isFinite(Date.parse(createdAt))) fail();
  const f = record(o.fulfillment);
  const behavior = f.behavior;
  if (
    behavior !== 'DELIVERY' &&
    behavior !== 'TAKE_AWAY' &&
    behavior !== 'DINE_IN' &&
    behavior !== 'OTHER'
  )
    fail();
  const delivery = behavior === 'DELIVERY' ? record(f.delivery) : null;
  const fulfillment: CustomerReceiptOrder['fulfillment'] =
    delivery && behavior === 'DELIVERY'
      ? {
          behavior,
          orderTypeLabel: string(f.orderTypeLabel),
          delivery: {
            customerName: string(delivery.customerName),
            normalizedPhone: string(delivery.normalizedPhone),
            address: string(delivery.address),
            zoneLabel: string(delivery.zoneLabel),
          },
        }
      : behavior !== 'DELIVERY'
        ? { behavior, orderTypeLabel: string(f.orderTypeLabel), delivery: null }
        : fail();
  const customer = o.onlineCustomer == null ? null : record(o.onlineCustomer);
  const identity = o.receiptSnapshot == null ? null : record(o.receiptSnapshot);
  const checkout = o.checkoutSnapshot == null ? null : record(o.checkoutSnapshot);
  const serviceChargeMinor = amount(o.serviceChargeMinor ?? checkout?.serviceChargeMinor ?? 0);
  const taxMinor = amount(o.taxMinor ?? checkout?.taxMinor ?? 0);
  const items = list(o.items, (value) => {
    const i = record(value);
    return {
      productName: string(i.productName),
      quantity: amount(i.quantity, 1),
      unitPriceMinor: amount(i.unitPriceMinor),
      itemNote: optionalString(i.itemNote),
      ...(i.removedIngredients === undefined
        ? {}
        : {
            removedIngredients: list(i.removedIngredients, (value) => {
              const r = record(value);
              if (
                Object.keys(r).length !== 1 ||
                typeof r.label !== 'string' ||
                r.label.length < 1 ||
                r.label.length > 80
              )
                fail();
              return { label: string(r.label) };
            }),
          }),
      modifiers: list(i.modifiers, (value) => {
        const m = record(value);
        return {
          label: string(m.label),
          quantity: amount(m.quantity, 1),
          unitPriceMinor: amount(m.unitPriceMinor),
        };
      }),
      comboBeverages: list(i.comboBeverages, (value) => {
        const b = record(value);
        return { productId: string(b.productId), label: string(b.label) };
      }),
    };
  });
  const itemsSubtotalMinor = amount(o.itemsSubtotalMinor);
  const totalMinor = amount(o.totalMinor),
    deliveryFeeMinor = amount(o.deliveryFeeMinor),
    discountMinor = amount(o.discountMinor);
  const itemSum = items.reduce(
    (acc, i) =>
      acc +
      BigInt(i.quantity) *
        (BigInt(i.unitPriceMinor) +
          i.modifiers.reduce((s, m) => s + BigInt(m.quantity) * BigInt(m.unitPriceMinor), 0n)),
    0n,
  );
  if (
    !items.length ||
    itemSum !== BigInt(itemsSubtotalMinor) ||
    BigInt(totalMinor) !==
      BigInt(itemsSubtotalMinor) +
        BigInt(deliveryFeeMinor) +
        BigInt(serviceChargeMinor) +
        BigInt(taxMinor) -
        BigInt(discountMinor)
  )
    fail();
  const payments = list(o.payments, (value) => {
    const p = record(value),
      received = p.receivedMinor == null ? null : amount(p.receivedMinor),
      change = p.changeMinor == null ? null : amount(p.changeMinor),
      allocated = amount(p.allocatedMinor, 1);
    if (
      (received === null) !== (change === null) ||
      (received !== null && BigInt(received) - BigInt(change!) !== BigInt(allocated))
    )
      fail();
    return {
      method: { label: string(record(p.method).label) },
      allocatedMinor: allocated,
      receivedMinor: received,
      changeMinor: change,
    };
  });
  const intent = o.onlinePaymentIntent == null ? null : record(o.onlinePaymentIntent);
  const allocations = intent
    ? list(intent.paymentAllocations, (value) => {
        const p = record(value);
        if (p.method !== 'CASH' && p.method !== 'INSTAPAY') fail();
        return { method: p.method, amountMinor: amount(p.amountMinor, 1) } as const;
      })
    : null;
  if (
    data.status === 'ACTIVE' &&
    (!allocations ||
      payments.length ||
      new Set(allocations.map((x) => x.method)).size !== allocations.length ||
      sum(allocations.map((x) => x.amountMinor)) !== BigInt(totalMinor))
  )
    fail();
  if (
    data.status === 'DONE' &&
    (allocations || sum(payments.map((x) => x.allocatedMinor)) !== BigInt(totalMinor))
  )
    fail();
  return {
    status: data.status,
    order: {
      displayOrderLabel: number,
      operatorName: string(o.operatorName),
      createdAt,
      fulfillment,
      ...(customer
        ? {
            onlineCustomer: {
              name: string(customer.name),
              normalizedPhone: string(customer.normalizedPhone),
            },
          }
        : {}),
      ...(identity
        ? {
            receiptSnapshot: {
              shopDisplayName: string(identity.shopDisplayName),
              address: optionalString(identity.address),
              contactPhone: optionalString(identity.contactPhone),
              footer: optionalString(identity.footer),
            },
          }
        : {}),
      items,
      orderNote: optionalString(o.orderNote),
      itemsSubtotalMinor,
      totalMinor,
      deliveryFeeMinor,
      discountMinor,
      serviceChargeMinor,
      taxMinor,
      ...(checkout
        ? {
            checkoutSnapshot: {
              serviceChargeBps: amount(checkout.serviceChargeBps ?? 0),
              taxBps: amount(checkout.taxBps ?? 0),
            },
          }
        : {}),
      payments,
      ...(allocations ? { onlinePaymentIntent: { paymentAllocations: allocations } } : {}),
    },
  };
}
