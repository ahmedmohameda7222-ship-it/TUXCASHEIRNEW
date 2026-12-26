import type { FinanceDayReport } from '@tux/admin-contracts';
import { useState } from 'react';

import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { useShopScope } from '../shops/ShopScopeProvider';
import { FinanceSectionNav } from './FinanceSectionNav';
import { formatEgp } from './money';
import { useFinanceOperations } from './useFinanceOperations';
import './finance.css';

export type FinanceReconciliationFactsModel = Pick<
  FinanceDayReport,
  'businessDayStatus' | 'paymentBreakdown' | 'cashierReconciliations' | 'operationsReconciliation'
>;

/**
 * Read-only facts from the existing authorized Finance day projection.
 * The Operations close record is independent of recorded payment totals and
 * Finance-posted cashier reconciliations. Never infer one from the other.
 */
export function FinanceReconciliationFacts({ facts }: { facts: FinanceReconciliationFactsModel }) {
  const physical = facts.businessDayStatus === 'CLOSED' ? facts.operationsReconciliation : null;
  // Short and over counts stay separate, including across cash/non-cash methods.
  const variances = { cashShort: 0n, cashOver: 0n, nonCashShort: 0n, nonCashOver: 0n };
  for (const line of physical?.lines ?? []) {
    const delta = BigInt(line.varianceMinor);
    if (line.logicType === 'CASH') {
      if (delta < 0n) variances.cashShort -= delta;
      else variances.cashOver += delta;
    } else {
      if (delta < 0n) variances.nonCashShort -= delta;
      else variances.nonCashOver += delta;
    }
  }
  const cashLines = physical?.lines.filter((line) => line.logicType === 'CASH') ?? [];
  const cashExpected = cashLines.reduce((sum, line) => sum + BigInt(line.expectedMinor), 0n);
  const cashActual = cashLines.reduce((sum, line) => sum + BigInt(line.actualMinor), 0n);
  const cashDifference = cashActual - cashExpected;
  const differences = physical?.lines.filter((line) => line.varianceMinor !== 0) ?? [];
  const amountOrUnavailable = (amount: bigint) =>
    cashLines.length ? formatEgp(amount) : 'Not available';
  return (
    <div className="tux-finance-reconciliation-facts">
      {facts.businessDayStatus !== 'CLOSED' ? (
        <p role="status">
          Awaiting Operations count. This Business Day remains open; no physical actual or variance
          has been verified.
        </p>
      ) : physical ? (
        <p role="status">Business Day closed. Original Operations counts are available.</p>
      ) : (
        <p role="status">
          Business Day closed. No synced Operations physical count is available yet.
        </p>
      )}
      {physical ? (
        <section
          aria-label="Operations physical close"
          className="tux-finance-reconciliation-section"
        >
          <h2>Operations physical close</h2>
          <p>
            Counted{' '}
            {new Date(physical.countedAt).toLocaleString('en-EG', { timeZone: 'Africa/Cairo' })}
          </p>
          <dl
            className="tux-finance-overview-facts tux-finance-cash-summary"
            aria-label="Cash count summary"
          >
            <div>
              <dt>Expected cash</dt>
              <dd>{amountOrUnavailable(cashExpected)}</dd>
              <small>What the system calculated</small>
            </div>
            <div>
              <dt>Counted cash</dt>
              <dd>{amountOrUnavailable(cashActual)}</dd>
              <small>What Operations counted</small>
            </div>
            <div
              data-variance={
                cashDifference < 0n ? 'short' : cashDifference > 0n ? 'over' : 'matched'
              }
            >
              <dt>Cash difference</dt>
              <dd>{amountOrUnavailable(cashDifference)}</dd>
              <small>Actual minus expected</small>
            </div>
          </dl>
          <div className="tux-finance-count-layout">
            <section className="tux-finance-count-panel">
              <h3 id="counted-methods-heading">Counted vs expected</h3>
              <p>All recorded payment methods · this Business Day</p>
              <table
                className="tux-finance-count-table"
                role="table"
                aria-labelledby="counted-methods-heading"
              >
                <thead role="rowgroup">
                  <tr role="row">
                    <th>Payment method</th>
                    <th>Expected</th>
                    <th>Actual</th>
                    <th>Difference</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {physical.lines.map((line) => {
                    const state =
                      line.varianceMinor < 0
                        ? 'short'
                        : line.varianceMinor > 0
                          ? 'over'
                          : 'matched';
                    return (
                      <tr role="row" key={line.paymentMethodId}>
                        <th role="rowheader" scope="row">
                          {line.label}
                          <small>
                            {line.logicType === 'CASH'
                              ? 'Physically counted'
                              : 'Operations recorded total'}
                          </small>
                        </th>
                        <td role="cell">
                          <span className="tux-finance-cell-label">Expected: </span>
                          {formatEgp(line.expectedMinor)}
                        </td>
                        <td role="cell">
                          <span className="tux-finance-cell-label">Physical actual: </span>
                          {formatEgp(line.actualMinor)}
                        </td>
                        <td role="cell" data-variance={state}>
                          <span className="tux-finance-cell-label">Physical variance: </span>
                          {formatEgp(line.varianceMinor)}
                        </td>
                        <td role="cell">
                          <span className="tux-finance-variance-badge" data-variance={state}>
                            {state === 'short' ? 'Short' : state === 'over' ? 'Over' : 'Matched'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            <section className="tux-finance-count-panel tux-finance-count-attention">
              <h3>What needs attention</h3>
              <p>
                Operations recorded reasons when the day closed. A difference does not automatically
                mean missing money or theft.
              </p>
              <dl className="tux-finance-variance-summary" aria-label="Variance summary">
                <div>
                  <dt>Cash</dt>
                  <dd>Cash shortfall: {formatEgp(variances.cashShort)}</dd>
                  <dd>Cash overage: {formatEgp(variances.cashOver)}</dd>
                </div>
                <div>
                  <dt>Non-cash</dt>
                  <dd>Non-cash shortfall: {formatEgp(variances.nonCashShort)}</dd>
                  <dd>Non-cash overage: {formatEgp(variances.nonCashOver)}</dd>
                </div>
              </dl>
              {differences.length ? (
                <ul className="tux-finance-attention-list">
                  {differences.map((line) => (
                    <li key={line.paymentMethodId}>
                      <strong>{line.label}</strong>
                      <span
                        className="tux-finance-variance-badge"
                        data-variance={line.varianceMinor < 0 ? 'short' : 'over'}
                      >
                        {line.varianceMinor < 0 ? 'Short' : 'Over'}{' '}
                        {formatEgp(
                          BigInt(line.varianceMinor) < 0n
                            ? -BigInt(line.varianceMinor)
                            : BigInt(line.varianceMinor),
                        )}
                      </span>
                      {line.reason ? <p>Reason: {line.reason}</p> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No differences were recorded.</p>
              )}
              <small>
                Difference = actual minus expected. Negative means short; positive means over.
                Financial adjustments and approvals remain separately audited.
              </small>
            </section>
          </div>
        </section>
      ) : null}
      <details className="tux-finance-supporting" open={!physical}>
        <summary>View supporting sales and payment breakdown</summary>
        <section
          aria-label="Recorded payment method totals"
          className="tux-finance-reconciliation-section"
        >
          <h2>Recorded payments by method</h2>
          <div className="tux-finance-reconciliation-grid">
            {Object.entries(facts.paymentBreakdown).map(([method, expectedMinor]) => (
              <dl key={method} className="tux-finance-reconciliation-card">
                <dt>{method}</dt>
                <dd>Recorded: {formatEgp(expectedMinor)}</dd>
                {!physical ? (
                  <>
                    <dd>Physical actual: Not available</dd>
                    <dd>Physical variance: Not available</dd>
                  </>
                ) : null}
              </dl>
            ))}
          </div>
          {Object.keys(facts.paymentBreakdown).length === 0 ? (
            <EmptyState
              title="No recorded payment methods"
              description="No payment breakdown is available for the selected Business Day."
            />
          ) : null}
        </section>
      </details>
      <details className="tux-finance-supporting">
        <summary>Advanced financial review · posted cashier counts</summary>
        <section
          aria-label="Posted cashier reconciliations"
          className="tux-finance-reconciliation-section"
        >
          <h2>Finance-posted cashier reconciliation</h2>
          <p>
            Cashier reconciliations are Finance records. They do not constitute a method-by-method
            Operations physical-close record.
          </p>
          {facts.cashierReconciliations.length > 0 ? (
            <ul className="tux-finance-reconciliation-list">
              {facts.cashierReconciliations.map((record) => (
                <li key={record.cashierWorkerId}>
                  <strong>Cashier {record.cashierWorkerId.slice(0, 8)}</strong>
                  <span>Expected: {formatEgp(record.expectedMinor)}</span>
                  <span>Actual: {formatEgp(record.actualMinor)}</span>
                  <span>Variance: {formatEgp(record.varianceMinor)}</span>
                  {record.reason ? <span>Reason: {record.reason}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">No Finance-posted cashier cash count is available for this day.</p>
          )}
        </section>
      </details>
    </div>
  );
}

export function FinanceReconciliationPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [selectedDay, setSelectedDay] = useState('');
  const financeDays = useFinanceOperations(shopId, undefined, ['days']);
  const days = financeDays.daysQuery.data?.days ?? [];
  const activeDay = days.find((day) => day.id === selectedDay) ?? days[0];
  const reportQuery = useFinanceOperations(shopId, activeDay?.id, ['day']);
  const report = reportQuery.dayQuery.data;
  const authorizedReport =
    report && report.shopId === shopId && report.businessDayId === activeDay?.id ? report : null;

  if (!shopId) {
    return (
      <PageScaffold
        eyebrow="Finance"
        title="Reconciliation"
        description="Select one authorized shop to review its recorded Business Day."
      />
    );
  }

  return (
    <PageScaffold
      eyebrow="Finance"
      title="Reconciliation"
      description="Read-only review. Physical counting and Business Day closure remain owned by Operations."
    >
      <FinanceSectionNav
        active="reconciliation"
        canReconcile={principal.permissions.includes('finance.reconcile')}
      />
      {financeDays.daysQuery.isLoading ? <LoadingState title="Loading Business Days" /> : null}
      {financeDays.daysQuery.isError ? (
        <ErrorState
          title="Business Days unavailable"
          action={
            <button
              type="button"
              className="admin-secondary-button"
              onClick={() => void financeDays.daysQuery.refetch()}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {!financeDays.daysQuery.isLoading && !financeDays.daysQuery.isError && days.length === 0 ? (
        <EmptyState
          title="No Business Day recorded"
          description="Start a Business Day in Operations to make recorded financial facts available."
        />
      ) : null}
      {days.length > 0 && activeDay ? (
        <label className="tux-finance-day-picker">
          Business Day
          <select
            value={activeDay.id}
            onChange={(event) => setSelectedDay(event.currentTarget.value)}
          >
            {days.map((day) => (
              <option key={day.id} value={day.id}>
                {new Date(day.started_at).toLocaleString('en-EG', {
                  timeZone: 'Africa/Cairo',
                })}{' '}
                · {day.status}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {activeDay && reportQuery.dayQuery.isLoading ? (
        <LoadingState title="Loading recorded reconciliation facts" />
      ) : null}
      {activeDay && reportQuery.dayQuery.isError ? (
        <ErrorState
          title="Reconciliation facts unavailable"
          action={
            <button
              type="button"
              className="admin-secondary-button"
              onClick={() => void reportQuery.dayQuery.refetch()}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {authorizedReport ? <FinanceReconciliationFacts facts={authorizedReport} /> : null}
      {activeDay &&
      !authorizedReport &&
      !reportQuery.dayQuery.isLoading &&
      !reportQuery.dayQuery.isError ? (
        <EmptyState
          title="No verified reconciliation facts"
          description="The selected Business Day has no authorized financial report available."
        />
      ) : null}
    </PageScaffold>
  );
}
