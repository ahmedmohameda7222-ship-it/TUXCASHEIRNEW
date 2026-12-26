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
          <div className="tux-finance-reconciliation-grid" aria-label="Variance summary">
            <dl className="tux-finance-reconciliation-card">
              <dt>Cash</dt>
              <dd>Cash shortfall: {formatEgp(variances.cashShort)}</dd>
              <dd>Cash overage: {formatEgp(variances.cashOver)}</dd>
            </dl>
            <dl className="tux-finance-reconciliation-card">
              <dt>Non-cash</dt>
              <dd>Non-cash shortfall: {formatEgp(variances.nonCashShort)}</dd>
              <dd>Non-cash overage: {formatEgp(variances.nonCashOver)}</dd>
            </dl>
          </div>
          <div className="tux-finance-reconciliation-grid">
            {physical.lines.map((line) => (
              <dl className="tux-finance-reconciliation-card" key={line.paymentMethodId}>
                <dt>
                  {line.label} · {line.logicType}
                </dt>
                <dd>Expected: {formatEgp(line.expectedMinor)}</dd>
                <dd>Physical actual: {formatEgp(line.actualMinor)}</dd>
                <dd>Physical variance: {formatEgp(line.varianceMinor)}</dd>
                {line.reason ? <dd>Reason: {line.reason}</dd> : null}
              </dl>
            ))}
          </div>
        </section>
      ) : null}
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
