import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  OnlinePaymentAllocationList,
  readOnlinePaymentPlan,
  parsePositiveMinor,
} from './OnlinePaymentPlan';
describe('online payment view', () => {
  it('shows exact customer-specified split without fabrication', () => {
    const plan = readOnlinePaymentPlan({
      requestedTotalMinor: 12000,
      paymentAllocations: [
        { method: 'CASH', amountMinor: 4000 },
        { method: 'INSTAPAY', amountMinor: 8000 },
      ],
    });
    expect(plan?.allocations[1]?.amountMinor).toBe(8000);
    const html = renderToStaticMarkup(<OnlinePaymentAllocationList plan={plan!} />);
    expect(html).toContain('InstaPay');
    expect(html).toContain('Cash');
  });
  it('rejects absent, duplicate and incorrect totals and invalid amount inputs', () => {
    expect(readOnlinePaymentPlan({ requestedTotalMinor: 12000 })).toBeNull();
    expect(
      readOnlinePaymentPlan({
        requestedTotalMinor: 12000,
        paymentAllocations: [{ method: 'CASH', amountMinor: 10000 }],
      }),
    ).toBeNull();
    expect(
      readOnlinePaymentPlan({
        requestedTotalMinor: 12000,
        paymentAllocations: [
          { method: 'CASH', amountMinor: 6000 },
          { method: 'CASH', amountMinor: 6000 },
        ],
      }),
    ).toBeNull();
    expect(parsePositiveMinor('0')).toBeNull();
    expect(parsePositiveMinor('3.333')).toBeNull();
    expect(parsePositiveMinor('12.50')).toBe(1250);
  });
});
