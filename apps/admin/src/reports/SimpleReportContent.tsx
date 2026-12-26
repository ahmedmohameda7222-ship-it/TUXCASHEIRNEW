import type {
  SimpleReportResponse,
  SimpleProductRow,
  SimpleInventoryRow,
  SalesGroup,
} from '@tux/admin-contracts';
import { Link } from 'wouter';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { EmptyState } from '../components/feedback/AdminStates';
import { formatEgp } from '../finance/money';
export const reportLabels = {
  sales: 'Sales',
  products: 'Product Performance',
  profit: 'Profit & Costs',
  'inventory-consumption': 'Inventory & Purchasing',
} as const;
export type SalesGroupType = 'all' | 'daily' | 'hourly' | 'fulfillment' | 'sources';
export type ReportSelection =
  | { type: 'sales'; groupType: SalesGroupType; groupKey?: string; label: string }
  | { type: 'product'; row: SimpleProductRow }
  | { type: 'inventory'; row: SimpleInventoryRow };
const amount = (minor: number | null) => (minor === null ? 'Unavailable' : formatEgp(minor));
const number = (n: number) =>
  new Intl.NumberFormat('en-EG', { maximumFractionDigits: 2 }).format(n);
export const quantity = (micros: number, unit: string) =>
  `${new Intl.NumberFormat('en-EG', { maximumFractionDigits: 6 }).format(micros / 1e6)} ${unit.toLowerCase() === 'piece' || unit.toLowerCase() === 'pieces' ? (Math.abs(micros) === 1e6 ? 'pc' : 'pcs') : unit}`;
function ChartBar({ value, max }: { value: number; max: number }) {
  return (
    <span
      aria-hidden="true"
      className="tux-report-chart-track"
      data-negative={value < 0 ? 'true' : undefined}
    >
      <span style={{ width: `${max ? Math.min(100, (Math.abs(value) / max) * 100) : 0}%` }} />
    </span>
  );
}
function SalesChart({
  title,
  groups,
  groupType,
  onSelect,
  canDrill,
}: {
  title: string;
  canDrill: boolean;
  groups: readonly SalesGroup[];
  groupType: Exclude<SalesGroupType, 'all'>;
  onSelect(selection: ReportSelection): void;
}) {
  const max = Math.max(0, ...groups.map((g) => Math.abs(g.netSalesMinor)));
  const Row = canDrill ? 'button' : 'div';
  return (
    <section className="tux-report-card" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <small>Net sales · EGP</small>
      </header>
      {groups.length === 0 ? (
        <p className="tux-report-empty-line">No activity for the period.</p>
      ) : (
        <div className="tux-report-chart-list">
          {groups.map((g) => (
            <Row
              type={canDrill ? 'button' : undefined}
              className="tux-report-chart-row"
              key={g.key}
              onClick={
                canDrill
                  ? () => onSelect({ type: 'sales', groupType, groupKey: g.key, label: g.label })
                  : undefined
              }
            >
              <span className="tux-report-chart-line">
                <strong>{g.label}</strong>
                <span>
                  {formatEgp(g.netSalesMinor)}
                  {canDrill ? <ChevronRight size={16} aria-hidden="true" /> : null}
                </span>
              </span>
              <ChartBar value={g.netSalesMinor} max={max} />
              <small>
                {number(g.paidOrderCount)} paid {g.paidOrderCount === 1 ? 'order' : 'orders'}
              </small>
            </Row>
          ))}
        </div>
      )}
    </section>
  );
}
export function SimpleReportContent({
  data,
  category,
  onCategory,
  onSelect,
  canDrillOrders = true,
}: {
  data: SimpleReportResponse;
  canDrillOrders?: boolean;
  category: string;
  onCategory(value: string): void;
  onSelect(selection: ReportSelection): void;
}) {
  switch (data.area) {
    case 'sales':
      return (
        <div className="tux-report-flow">
          <AdminMetricStrip
            label="Sales summary"
            metrics={[
              {
                id: 'sales',
                label: 'Net sales',
                value: formatEgp(data.netSalesMinor),
                ...(canDrillOrders
                  ? {
                      onSelect: () =>
                        onSelect({ type: 'sales', groupType: 'all', label: 'Net sales activity' }),
                    }
                  : {}),
              },
              {
                id: 'paid',
                label: 'Paid orders',
                value: number(data.paidOrderCount),
              },
              { id: 'all', label: 'All orders', value: number(data.totalOrderCount) },
              {
                id: 'avg',
                label: 'Average paid order',
                value: data.averageOrderMinor === null ? null : formatEgp(data.averageOrderMinor),
              },
            ]}
          />
          <div className="tux-report-grid">
            <SalesChart
              title="Daily sales"
              groups={data.daily}
              groupType="daily"
              onSelect={onSelect}
              canDrill={canDrillOrders}
            />
            <SalesChart
              title="Hourly activity"
              groups={data.hourly}
              groupType="hourly"
              onSelect={onSelect}
              canDrill={canDrillOrders}
            />
            <SalesChart
              title="Fulfillment"
              groups={data.fulfillment}
              groupType="fulfillment"
              onSelect={onSelect}
              canDrill={canDrillOrders}
            />
            <SalesChart
              title="Order sources"
              groups={data.sources}
              groupType="sources"
              onSelect={onSelect}
              canDrill={canDrillOrders}
            />
          </div>
        </div>
      );
    case 'products': {
      const categories = [
        ...new Set(data.rows.flatMap((row) => (row.category === null ? [] : [row.category]))),
      ].sort();
      const rows = data.rows
        .filter(
          (r) =>
            category === '__all__' ||
            (category === '__none__' ? r.category === null : r.category === category),
        )
        .sort((a, b) => b.revenueMinor - a.revenueMinor || b.unitsSold - a.unitsSold);
      const filtered = category !== '__all__';
      const dollars = filtered
        ? rows.reduce((s, r) => s + BigInt(r.revenueMinor), 0n)
        : BigInt(data.revenueMinor);
      const units = filtered ? rows.reduce((s, r) => s + r.unitsSold, 0) : data.unitsSold;
      const max = Math.max(0, ...rows.map((r) => Math.abs(r.revenueMinor)));
      return (
        <div className="tux-report-flow">
          <AdminMetricStrip
            label="Product summary"
            metrics={[
              { id: 'rev', label: 'Net merchandise revenue', value: formatEgp(dollars) },
              { id: 'units', label: 'Net units sold', value: number(units) },
              { id: 'products', label: 'Products with activity', value: number(rows.length) },
            ]}
          />
          <section className="tux-report-card">
            <header>
              <h2>Product ranking</h2>
              <label>
                Category
                <select value={category} onChange={(e) => onCategory(e.target.value)}>
                  <option value="__all__">All categories</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                  {data.rows.some((r) => r.category === null) ? (
                    <option value="__none__">Uncategorized</option>
                  ) : null}
                </select>
              </label>
            </header>
            <small>
              Includes allocated discounts and linked returns; generic cash refunds are not
              attributed to products.
            </small>
            {rows.length === 0 ? (
              <EmptyState title="No products sold" />
            ) : (
              <ol className="tux-report-product-list">
                {rows.map((r, i) => (
                  <li key={r.productId}>
                    <button
                      className="tux-report-rank"
                      onClick={() => onSelect({ type: 'product', row: r })}
                    >
                      <span className="tux-report-rank-index">{i + 1}</span>
                      <span className="tux-report-rank-main">
                        <strong>{r.name}</strong>
                        <small>
                          {r.category ?? 'Uncategorized'} · {number(r.unitsSold)} units
                        </small>
                        <ChartBar value={r.revenueMinor} max={max} />
                      </span>
                      <b>{formatEgp(r.revenueMinor)}</b>
                      <ChevronRight size={17} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      );
    }
    case 'profit': {
      const margin =
        data.operatingProfitMinor === null || data.netSalesMinor === 0
          ? null
          : (data.operatingProfitMinor / data.netSalesMinor) * 100;
      const facts = [
        { label: 'Net sales', amount: data.netSalesMinor },
        { label: 'Cost of goods sold', amount: data.cogsMinor },
        { label: 'Gross profit', amount: data.grossProfitMinor },
        { label: 'Paid salaries', amount: data.salariesPaidMinor },
        { label: 'Other operating expenses', amount: data.otherExpensesMinor },
        { label: 'Waste cost', amount: data.wasteCostMinor },
      ];
      const max = Math.max(0, ...facts.map((f) => Math.abs(f.amount ?? 0)));
      return (
        <div className="tux-report-flow">
          <AdminMetricStrip
            label="Profit summary"
            metrics={[
              { id: 'sales', label: 'Net sales', value: formatEgp(data.netSalesMinor) },
              {
                id: 'gross',
                label: 'Gross profit',
                value: data.grossProfitMinor === null ? null : formatEgp(data.grossProfitMinor),
              },
              {
                id: 'profit',
                label: 'Estimated operating profit',
                value:
                  data.operatingProfitMinor === null ? null : formatEgp(data.operatingProfitMinor),
              },
              {
                id: 'margin',
                label: 'Estimated operating margin',
                value: margin === null ? null : `${number(margin)}%`,
              },
            ]}
          />
          <p className="tux-report-muted" style={{ margin: 0 }}>
            Operating estimate · paid salaries and recorded costs
          </p>
          {data.missingCostCount > 0 ? (
            <p className="tux-report-notice" role="status">
              {number(data.missingCostCount)} records have incomplete costs. Profit figures remain
              unavailable where costs are missing.
            </p>
          ) : null}
          <div className="tux-report-grid">
            <section className="tux-report-card">
              <header>
                <h2>Income and costs</h2>
                <small>EGP</small>
              </header>
              <dl className="tux-report-fact-list">
                {facts.map((f) => (
                  <div key={f.label}>
                    <dt>{f.label}</dt>
                    <dd>{amount(f.amount)}</dd>
                    {f.amount !== null ? <ChartBar value={f.amount} max={max} /> : null}
                  </div>
                ))}
              </dl>
            </section>
            <section className="tux-report-card">
              <header>
                <h2>Operating expense breakdown</h2>
              </header>
              {data.expenseBreakdown.length === 0 ? (
                <p className="tux-report-empty-line">No operating expenses recorded.</p>
              ) : (
                <dl className="tux-report-fact-list">
                  {data.expenseBreakdown.map((e, i) => (
                    <div key={e.label + i}>
                      <dt>{e.label}</dt>
                      <dd>{formatEgp(e.amountMinor)}</dd>
                      <ChartBar
                        value={e.amountMinor}
                        max={Math.max(
                          0,
                          ...data.expenseBreakdown.map((e) => Math.abs(e.amountMinor)),
                        )}
                      />
                    </div>
                  ))}
                </dl>
              )}
              <Link className="admin-secondary-button" href="/finance/expenses">
                View expenses <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </section>
          </div>
        </div>
      );
    }
    case 'inventory-consumption':
      return (
        <div className="tux-report-flow">
          <AdminMetricStrip
            label="Inventory summary"
            metrics={[
              {
                id: 'used',
                label: 'Consumed value',
                value: data.consumedCostMinor === null ? null : formatEgp(data.consumedCostMinor),
              },
              {
                id: 'purchases',
                label: 'Purchase value',
                value: formatEgp(data.purchaseValueMinor),
              },
              {
                id: 'waste',
                label: 'Waste cost',
                value: data.wasteCostMinor === null ? null : formatEgp(data.wasteCostMinor),
              },
            ]}
          />
          {data.missingCostCount > 0 ? (
            <p className="tux-report-notice" role="status">
              Cost information is missing for {number(data.missingCostCount)} records.
            </p>
          ) : null}
          <section className="tux-report-card">
            <header>
              <h2>Inventory and purchases by item</h2>
            </header>
            {data.rows.length === 0 ? (
              <EmptyState title="No inventory activity" />
            ) : (
              <ul className="tux-report-inventory-list">
                {data.rows.map((r) => (
                  <li key={r.inventoryItemId}>
                    <button
                      className="tux-report-inventory-row"
                      onClick={() => onSelect({ type: 'inventory', row: r })}
                    >
                      <span className="tux-report-inventory-name">
                        <strong>{r.name}</strong>
                        <ChevronRight size={18} />
                      </span>
                      <span>
                        <small>Consumed</small>
                        <b>{quantity(r.usedMicros, r.unit)}</b>
                      </span>
                      <span>
                        <small>Purchased</small>
                        <b>{quantity(r.purchasedMicros, r.unit)}</b>
                      </span>
                      <span>
                        <small>Purchase value</small>
                        <b>{formatEgp(r.purchaseValueMinor)}</b>
                      </span>
                      <span>
                        <small>Waste</small>
                        <b>{quantity(r.wasteMicros, r.unit)}</b>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      );
  }
}
export function ReportItemDetail({
  selection,
}: {
  selection: Exclude<ReportSelection, { type: 'sales' }>;
}) {
  if (selection.type === 'product') {
    const r = selection.row;
    return (
      <section className="tux-report-detail">
        <h2>{r.name}</h2>
        <small>{r.category ?? 'Uncategorized'}</small>
        <dl className="tux-report-fact-list">
          <div>
            <dt>Net units sold</dt>
            <dd>{number(r.unitsSold)}</dd>
          </div>
          <div>
            <dt>Net merchandise revenue</dt>
            <dd>{formatEgp(r.revenueMinor)}</dd>
          </div>
        </dl>
        <Link
          className="admin-secondary-button"
          href={'/catalog/products/' + encodeURIComponent(r.productId)}
        >
          Open product <ArrowUpRight size={16} />
        </Link>
      </section>
    );
  }
  const r = selection.row;
  return (
    <section className="tux-report-detail">
      <h2>{r.name}</h2>
      <dl className="tux-report-fact-list">
        {[
          { label: 'Consumed', value: quantity(r.usedMicros, r.unit) },
          { label: 'Consumed value', value: amount(r.consumedCostMinor) },
          { label: 'Purchased', value: quantity(r.purchasedMicros, r.unit) },
          { label: 'Purchase value', value: formatEgp(r.purchaseValueMinor) },
          { label: 'Waste', value: quantity(r.wasteMicros, r.unit) },
          { label: 'Waste cost', value: amount(r.wasteCostMinor) },
          { label: 'Previous unit price (' + r.unit + ')', value: amount(r.previousPriceMinor) },
          { label: 'Latest unit price (' + r.unit + ')', value: amount(r.latestPriceMinor) },
        ].map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      <Link
        href={'/inventory/' + encodeURIComponent(r.inventoryItemId)}
        className="admin-secondary-button"
      >
        Open inventory item <ArrowUpRight size={16} />
      </Link>
    </section>
  );
}
