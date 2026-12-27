import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DailyCloseDay } from '@tux/admin-contracts';
import { DailyCashFacts, varianceValue } from './FinanceReconciliationPage';
import { rangeForPeriod, cairoToday } from './financeDates';
const day: DailyCloseDay = {
  businessDayId: 'day',
  businessDayStatus: 'CLOSED',
  startedAt: '2026-10-25T06:00:00Z',
  endedAt: '2026-10-25T19:00:00Z',
  localDate: '2026-10-25',
  orderCount: 2,
  paidOrderCount: 2,
  grossPaymentsMinor: 12000,
  postedRefundsMinor: 0,
  netSalesMinor: 12000,
  paymentMethods: [],
  cashExpectedMinor: 12000,
  cashActualMinor: 11650,
  cashVarianceMinor: -350,
  financialFinalized: true,
  reconciliation: {
    countedAt: '2026-10-25T19:00:00Z',
    lines: [
      {
        paymentMethodId: 'cash',
        label: 'Cash',
        logicType: 'CASH',
        expectedMinor: 12000,
        actualMinor: 11650,
        varianceMinor: -350,
        reason: 'Short count',
      },
    ],
  },
};
describe('read-only Daily Close', () => {
  it('does not present a stale physical count on an open day', () => {
    const html = renderToStaticMarkup(
      <DailyCashFacts day={{ ...day, businessDayStatus: 'OPEN' }} />,
    );
    expect(html).toContain('Not counted');
    expect(html).not.toContain('EGP 116.50');
    expect(html).not.toContain('Short count');
    expect(html).not.toContain('<button');
  });
  it('shows immutable recorded count and its reason', () => {
    const html = renderToStaticMarkup(<DailyCashFacts day={day} />);
    for (const value of ['EGP 120.00', 'EGP 116.50', 'EGP -3.50', 'Short count'])
      expect(html).toContain(value);
    expect(html).not.toContain('<button');
  });
  it('distinguishes a shortage, surplus and balanced count in the recorded facts', () => {
    for (const [variance, tone, expected] of [
      [-350, 'negative', 'EGP -3.50'],
      [350, 'positive', 'EGP +3.50'],
      [0, 'neutral', 'EGP 0.00'],
    ] as const) {
      const html = renderToStaticMarkup(
        <DailyCashFacts
          day={{
            ...day,
            cashActualMinor: 12000 + variance,
            cashVarianceMinor: variance,
            reconciliation: {
              ...day.reconciliation!,
              lines: [
                {
                  ...day.reconciliation!.lines[0]!,
                  actualMinor: 12000 + variance,
                  varianceMinor: variance,
                },
              ],
            },
          }}
        />,
      );
      expect(html.match(new RegExp(`data-variance="${tone}"`, 'g'))).toHaveLength(2);
      expect(html).toContain(expected);
    }
  });
  it('formats the positive magnitude of a shortfall as negative, a surplus as positive', () => {
    const aggregate = { count: 1, signedMinor: -150, shortfallMinor: 500, surplusMinor: 350 };
    expect(varianceValue(aggregate, 'shortfallMinor')).toBe('EGP -5.00');
    expect(varianceValue(aggregate, 'surplusMinor')).toBe('EGP +3.50');
    expect(varianceValue(aggregate, 'signedMinor')).toBe('EGP -1.50');
  });
  it('keeps missing cash figures unavailable, not zero', () => {
    const html = renderToStaticMarkup(
      <DailyCashFacts
        day={{
          ...day,
          cashExpectedMinor: null,
          cashActualMinor: null,
          cashVarianceMinor: null,
          reconciliation: null,
        }}
      />,
    );
    expect(html.match(/Not counted/g)).toHaveLength(3);
    expect(html).not.toContain('EGP 0.00');
  });
  it('distinguishes no recorded closes from a missing response and a real balanced close', () => {
    expect(varianceValue(undefined, 'signedMinor')).toBeNull();
    expect(
      varianceValue(
        { count: 0, signedMinor: 0, shortfallMinor: 0, surplusMinor: 0 },
        'signedMinor',
      ),
    ).toBe('Not counted');
    expect(
      varianceValue(
        { count: 1, signedMinor: 0, shortfallMinor: 0, surplusMinor: 0 },
        'signedMinor',
      ),
    ).toBe('EGP 0.00');
  });
  it('starts Egyptian week on Sunday and observes Cairo midnight', () => {
    expect(rangeForPeriod('week', '2026-12-26')).toEqual({
      startDate: '2026-12-20',
      endDate: '2026-12-26',
    });
    expect(cairoToday(new Date('2026-12-26T22:30:00Z'))).toBe('2026-12-27');
  });
});
