import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ordersCart = readFileSync(new URL('./OrdersCart.tsx', import.meta.url), 'utf8');
const onlineInbox = readFileSync(new URL('./OnlineOrderInboxPanel.tsx', import.meta.url), 'utf8');
const onlineCollection = readFileSync(
  new URL('./OnlinePaymentCollection.tsx', import.meta.url),
  'utf8',
);

describe('payment reference UI authority', () => {
  it('renders and persists required payment references in the POS cart', () => {
    expect(ordersCart).toContain('Payment reference');
    expect(ordersCart).toContain('requiresReference');
    expect(ordersCart).toContain('reference:');
    expect(ordersCart).toContain('referenceA');
    expect(ordersCart).toContain('referenceB');
  });

  it('defers payment references until collection and forwards required references on both single and split settlement', () => {
    expect(onlineInbox).toContain("payment: { mode: 'NONE' }");
    expect(onlineInbox).not.toContain('Payment reference');
    expect(onlineCollection).toContain(
      '(!method.requiresReference || !!references[method.id]?.trim())',
    );
    expect(onlineCollection).toContain('method.requiresReference ?');
    expect(onlineCollection).toContain('reference: references[a.method.id]?.trim() || null');
    expect(onlineCollection).toContain('referenceA: references[a.method.id]?.trim() || null');
    expect(onlineCollection).toContain('referenceB: references[b.method.id]?.trim() || null');
    expect(onlineCollection).toContain('onConfirm(payment)');
  });

  it('uses the canonical PaymentDraft confirmation fields in POS and online-order collection', () => {
    expect(ordersCart).toContain('manualConfirmed');
    expect(ordersCart).toContain('manualConfirmedA');
    expect(ordersCart).toContain('manualConfirmedB');
    expect(onlineCollection).toContain(
      '(!method.manualConfirmationRequired || confirmed[method.id])',
    );
    expect(onlineCollection).toContain('manualConfirmed: confirmed[a.method.id] ?? false');
    expect(onlineCollection).toContain('manualConfirmedA: confirmed[a.method.id] ?? false');
    expect(onlineCollection).toContain('manualConfirmedB: confirmed[b.method.id] ?? false');
    expect(onlineInbox).not.toContain('manualConfirmed:');
    expect(ordersCart).not.toContain('manuallyConfirmed');
    expect(onlineCollection).not.toContain('manuallyConfirmed');
  });
});
