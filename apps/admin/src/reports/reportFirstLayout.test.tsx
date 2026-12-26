import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  SimpleSalesReport,
  SimpleProfitReport,
  SimpleInventoryReport,
} from '@tux/admin-contracts';
import { Router } from 'wouter';
import { ReportNavigation, ReportPeriodPicker } from './ReportsPage';
import { SimpleReportContent, quantity } from './SimpleReportContent';
const range = { shopId: 'shop', fromDate: '2026-12-26', toDate: '2026-12-26' };
describe('Four selected reports', () => {
  it('exposes precisely four choices and five calendar periods', () => {
    const nav = renderToStaticMarkup(<ReportNavigation area="sales" onChange={() => {}} />);
    expect(nav.match(/<button /g)).toHaveLength(4);
    for (const label of [
      'Sales',
      'Product Performance',
      'Profit &amp; Costs',
      'Inventory &amp; Purchasing',
    ])
      expect(nav).toContain(label);
    expect(nav).not.toContain('Saved views');
    expect(nav).not.toContain('Targets');
    const controls = renderToStaticMarkup(
      <ReportPeriodPicker period="custom" range={range} onPeriod={() => {}} onRange={() => {}} />,
    );
    for (const label of ['Today', 'Week', 'Month', 'Year', 'Custom'])
      expect(controls).toContain(label);
    expect(controls.match(/type="date"/g)).toHaveLength(2);
  });
  it('renders independent canonical sales groups and four authoritative summary figures', () => {
    const group = { key: 'one', label: 'One', paidOrderCount: 2, netSalesMinor: 12345 };
    const data: SimpleSalesReport = {
      ...range,
      ok: true,
      area: 'sales',
      netSalesMinor: 12345,
      paidOrderCount: 2,
      totalOrderCount: 3,
      averageOrderMinor: 6173,
      daily: [group],
      hourly: [group],
      fulfillment: [group],
      sources: [group],
    };
    const html = renderToStaticMarkup(
      <SimpleReportContent
        data={data}
        category="__all__"
        onCategory={() => {}}
        onSelect={() => {}}
      />,
    );
    for (const label of [
      'Daily sales',
      'Hourly activity',
      'Fulfillment',
      'Order sources',
      'EGP 123.45',
      'Average paid order',
      'All orders',
      'Paid orders',
    ])
      expect(html).toContain(label);
  });
  it('renders no false sales drill actions when orders permission is unavailable', () => {
    const group = { key: 'one', label: 'One', paidOrderCount: 1, netSalesMinor: 12345 };
    const data: SimpleSalesReport = {
      ...range,
      ok: true,
      area: 'sales',
      netSalesMinor: 12345,
      paidOrderCount: 1,
      totalOrderCount: 2,
      averageOrderMinor: 12345,
      daily: [group],
      hourly: [group],
      fulfillment: [group],
      sources: [group],
    };
    const html = renderToStaticMarkup(
      <SimpleReportContent
        data={data}
        category="__all__"
        onCategory={() => {}}
        onSelect={() => {}}
        canDrillOrders={false}
      />,
    );
    expect(html).not.toContain('<button');
    expect(html).toContain('EGP 123.45');
  });
  it('does not silently turn unknown costs into zero profit', () => {
    const data: SimpleProfitReport = {
      ...range,
      ok: true,
      area: 'profit',
      netSalesMinor: 12345,
      cogsMinor: null,
      grossProfitMinor: null,
      salariesPaidMinor: 3000,
      wasteCostMinor: null,
      otherExpensesMinor: 2000,
      operatingProfitMinor: null,
      missingCostCount: 1,
      expenseBreakdown: [],
    };
    const html = renderToStaticMarkup(
      <Router ssrPath="/reports">
        <SimpleReportContent
          data={data}
          category="__all__"
          onCategory={() => {}}
          onSelect={() => {}}
        />
      </Router>,
    );
    expect(html).toContain('Unavailable');
    expect(html).toContain('incomplete costs');
    expect(html).toContain('Estimated operating profit');
    expect(html).toContain('Estimated operating margin');
    expect(html).toContain('paid salaries and recorded costs');
    expect(html).not.toContain('EGP 0.00');
  });
  it('keeps normalized units per item, not aggregate incompatible quantities', () => {
    const data: SimpleInventoryReport = {
      ...range,
      ok: true,
      area: 'inventory-consumption',
      consumedCostMinor: null,
      purchaseValueMinor: 3000,
      wasteCostMinor: null,
      missingCostCount: 1,
      rows: [
        {
          inventoryItemId: 'raw',
          name: 'Beef',
          unit: 'kg',
          usedMicros: 2250000,
          consumedCostMinor: null,
          purchasedMicros: 5000000,
          purchaseValueMinor: 3000,
          wasteMicros: 500000,
          wasteCostMinor: null,
          previousPriceMinor: 600,
          latestPriceMinor: 650,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <SimpleReportContent
        data={data}
        category="__all__"
        onCategory={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain('2.25 kg');
    expect(quantity(10_000_000, 'piece')).toBe('10 pcs');
    expect(quantity(1_000_000, 'piece')).toBe('1 pc');
    expect(html).toContain('5 kg');
    expect(html).toContain('0.5 kg');
    expect(html).toContain('Unavailable');
  });
});
