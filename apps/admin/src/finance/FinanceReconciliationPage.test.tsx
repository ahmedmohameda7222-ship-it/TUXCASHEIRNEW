import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { FinanceReconciliationFacts } from './FinanceReconciliationPage';

describe('read-only Finance reconciliation', () => {
  it('does not substitute zero or guessed physical count for an open day', () => {
    const html = renderToStaticMarkup(
      <FinanceReconciliationFacts
        facts={{
          businessDayStatus: 'OPEN',
          paymentBreakdown: { Cash: 10000 },
          cashierReconciliations: [],
        }}
      />,
    );
    expect(html).toContain('Awaiting Operations count');
    expect(html).toContain('Not available');
    expect(html).not.toContain('Actual: 0.00');
    expect(html).not.toContain('Close Business Day');
    expect(html).not.toContain('<button');
  });

  it('shows immutable Operations counts by payment-method ID, never substitutes recorded payments', () => {
    const html = renderToStaticMarkup(
      <FinanceReconciliationFacts
        facts={{
          businessDayStatus: 'CLOSED',
          paymentBreakdown: { Cash: 10000 },
          cashierReconciliations: [],
          operationsReconciliation: {
            countedAt: '2026-10-25T19:00:00Z',
            lines: [
              {
                paymentMethodId: 'cash-method',
                label: 'Cash',
                logicType: 'CASH',
                expectedMinor: 12000,
                actualMinor: 11650,
                varianceMinor: -350,
                reason: 'Short count',
              },
              {
                paymentMethodId: 'card-method',
                label: 'Card',
                logicType: 'CARD',
                expectedMinor: 0,
                actualMinor: 0,
                varianceMinor: 0,
                reason: null,
              },
            ],
          },
        }}
      />,
    );
    expect(html).toContain('Operations physical close');
    expect(html).toContain('EGP 120.00');
    expect(html).toContain('EGP 116.50');
    expect(html).toContain('EGP -3.50');
    expect(html).toContain('Short count');
    expect(html).toContain('EGP 0.00');
    expect(html).toContain('Recorded payments by method');
    expect(html).not.toContain('Physical actual: Not available');
    expect(html).not.toContain('<button');
  });

  it('does not present a physical count on an open day even if a stale count is supplied', () => {
    const html = renderToStaticMarkup(
      <FinanceReconciliationFacts
        facts={{
          businessDayStatus: 'OPEN',
          paymentBreakdown: { Cash: 10000 },
          cashierReconciliations: [],
          operationsReconciliation: {
            countedAt: '2026-10-25T19:00:00Z',
            lines: [
              {
                paymentMethodId: 'cash-method',
                label: 'Cash',
                logicType: 'CASH',
                expectedMinor: 90000,
                actualMinor: 90000,
                varianceMinor: 0,
                reason: null,
              },
            ],
          },
        }}
      />,
    );
    expect(html).toContain('Awaiting Operations count');
    expect(html).not.toContain('EGP 900.00');
  });

  it('displays existing posted cashier variances without mislabeling payment totals as actuals', () => {
    const html = renderToStaticMarkup(
      <FinanceReconciliationFacts
        facts={{
          businessDayStatus: 'CLOSED',
          paymentBreakdown: { Cash: 10000, Card: 5000 },
          cashierReconciliations: [
            {
              cashierWorkerId: 'cashier-1',
              expectedMinor: 10000,
              actualMinor: 9800,
              varianceMinor: -200,
              reason: 'Short count',
              postedAt: '2026-10-25T19:00:00.000Z',
            },
          ],
        }}
      />,
    );
    expect(html).toContain('Finance-posted cashier reconciliation');
    expect(html).toContain('EGP -2.00');
    expect(html).toContain('Short count');
    expect(html).toContain('Card');
    expect(html).toContain('Not available');
    expect(html).not.toContain('Record count');
  });
});
