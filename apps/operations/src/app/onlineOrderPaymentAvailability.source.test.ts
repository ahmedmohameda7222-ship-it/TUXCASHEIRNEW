import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const panelSource = readFileSync(new URL('./OnlineOrderInboxPanel.tsx', import.meta.url), 'utf8');
const paymentSource = readFileSync(
  new URL('../../../../packages/domain/src/payment.ts', import.meta.url),
  'utf8',
);

describe('online-order payment availability', () => {
  it('shares the trusted channel and delivery-zone predicates from the payment domain', () => {
    expect(paymentSource).toContain('export function paymentMethodSupportsChannel');
    expect(paymentSource).toContain('export function paymentMethodAllowedForDeliveryZone');
    expect(paymentSource).toContain('zoneRule?.allowed !== false');
  });

  it('uses customer intent directly and never selects a replacement payment method', () => {
    expect(panelSource).toContain('requestedPayment(request)');
    expect(panelSource).toContain("payment: { mode: 'NONE' }");
    expect(panelSource).not.toContain('Select authoritative payment');
    expect(panelSource).not.toContain('setPaymentMethodId');
  });
});
