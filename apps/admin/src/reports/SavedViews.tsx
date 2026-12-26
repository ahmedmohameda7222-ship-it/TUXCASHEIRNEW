import { useEffect, useRef, useState } from 'react';

import { InlineError } from '../components/feedback/AdminStates';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { parseEgpMinor, formatEgp } from '../finance/money';

import { REPORT_LABELS } from './ReportFilters';
import { matchingTargetForPeriod, validReportTargetPeriod } from './reportTargetPeriod';
import type {
  ReportConfigDraft,
  ReportFilters,
  SavedReportViewRow,
  ReportTargetRow,
} from './useReports';

export function SavedViews({
  shopId,
  saveOpenRequest,
  targetOpenRequest,
  views,
  targets,
  filters,
  canSetTargets,
  pending,
  error,
  onCommand,
  onApply,
}: {
  shopId: string;
  saveOpenRequest: number;
  targetOpenRequest: number;
  views: readonly SavedReportViewRow[];
  targets: readonly ReportTargetRow[];
  filters: ReportFilters;
  canSetTargets: boolean;
  pending: boolean;
  error: unknown;
  onCommand(draft: ReportConfigDraft): Promise<void>;
  onApply(view: SavedReportViewRow): void;
}) {
  const [showSave, setShowSave] = useState(false);
  const [showTarget, setShowTarget] = useState(false);
  const [name, setName] = useState('');
  const [targetMetric, setTargetMetric] = useState<ReportTargetRow['metric']>('NET_SALES');
  const [targetAmount, setTargetAmount] = useState('');
  const [targetStart, setTargetStart] = useState(filters.fromDate);
  const [targetEnd, setTargetEnd] = useState(filters.toDate);
  const [localError, setLocalError] = useState<string | null>(null);
  const previousSaveRequest = useRef(saveOpenRequest);
  const previousTargetRequest = useRef(targetOpenRequest);

  useEffect(() => {
    if (previousSaveRequest.current === saveOpenRequest) return;
    previousSaveRequest.current = saveOpenRequest;
    setLocalError(null);
    setShowSave(true);
  }, [saveOpenRequest]);

  useEffect(() => {
    if (previousTargetRequest.current === targetOpenRequest) return;
    previousTargetRequest.current = targetOpenRequest;
    if (!canSetTargets) return;
    setTargetStart(filters.fromDate);
    setTargetEnd(filters.toDate);
    setLocalError(null);
    setShowTarget(true);
  }, [targetOpenRequest, canSetTargets, filters.fromDate, filters.toDate]);

  async function saveView() {
    if (!name.trim()) {
      setLocalError('Enter a view name.');
      return;
    }
    setLocalError(null);
    try {
      await onCommand({
        type: 'report.view.save',
        shopId,
        id: null,
        expectedVersion: 0,
        name: name.trim(),
        reportArea: filters.area,
        filters: {
          area: filters.area,
          fromDate: filters.fromDate,
          toDate: filters.toDate,
          source: filters.source,
          shopIds: filters.shopIds,
          comparePrevious: filters.comparePrevious,
          comparisonRange: filters.comparisonRange ?? 'previous',
          context: filters.context ?? {},
        },
        layout: {},
      });
      setShowSave(false);
      setName('');
      setLocalError(null);
    } catch {
      setLocalError('Unable to save report view. Your report has not been saved. Retry.');
    }
  }
  async function saveTarget() {
    try {
      if (!validReportTargetPeriod(targetStart, targetEnd)) {
        throw new Error('Select a valid target From/To period in ascending order.');
      }
      if (!targetAmount.trim()) throw new Error('Enter a target value.');
      const targetValue =
        targetMetric === 'NET_SALES' || targetMetric === 'WASTE'
          ? parseEgpMinor(targetAmount)
          : targetMetric === 'FOOD_COST_PERCENT'
            ? Math.round(Number(targetAmount) * 100)
            : Number(targetAmount);
      if (
        !Number.isSafeInteger(targetValue) ||
        targetValue < 0 ||
        (targetMetric === 'FOOD_COST_PERCENT' && targetValue > 10000)
      ) {
        throw new Error('Enter a valid nonnegative target.');
      }
      const existing = matchingTargetForPeriod(
        targets,
        shopId,
        targetMetric,
        targetStart,
        targetEnd,
      );
      await onCommand({
        type: 'report.target.set',
        shopId,
        metric: targetMetric,
        periodStart: targetStart,
        periodEnd: targetEnd,
        targetValue,
        expectedVersion: existing?.version ?? 0,
      });
      setShowTarget(false);
      setLocalError(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to save target. Retry.');
    }
  }

  return (
    <section className="tux-reports-config" aria-label="Saved reports and targets">
      {error ? <InlineError>Unable to update report settings. Please retry.</InlineError> : null}
      <h2 id="tux-reports-saved-views">Saved views</h2>
      {views.length === 0 ? (
        <p>No saved report views yet.</p>
      ) : (
        <ul className="tux-reports-saved">
          {views.map((view) => (
            <li key={view.id}>
              <button
                className="admin-secondary-button"
                type="button"
                onClick={() => onApply(view)}
              >
                {view.name} · {REPORT_LABELS[view.reportArea]}
              </button>
              <button
                className="admin-secondary-button"
                type="button"
                disabled={pending}
                aria-label={`Delete view ${view.name}`}
                onClick={() => {
                  void onCommand({
                    type: 'report.view.delete',
                    shopId,
                    id: view.id,
                    expectedVersion: view.version,
                  }).catch(() => undefined);
                }}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <h2>Targets</h2>
      {targets.length === 0 ? (
        <p>No targets configured.</p>
      ) : (
        <ul className="tux-reports-saved">
          {targets.map((target) => (
            <li key={target.id}>
              <span>
                {target.metric.replaceAll('_', ' ')} · {target.periodStart}–{target.periodEnd}
              </span>
              <strong>
                {target.metric === 'NET_SALES' || target.metric === 'WASTE'
                  ? formatEgp(target.targetValue)
                  : target.metric === 'FOOD_COST_PERCENT'
                    ? `${(target.targetValue / 100).toLocaleString('en-EG', { maximumFractionDigits: 2 })}%`
                    : target.targetValue.toLocaleString('en-EG')}
              </strong>
            </li>
          ))}
        </ul>
      )}

      <AdminDialog
        open={showSave}
        title="Save report view"
        description="Save current report filters for this Admin account."
        onOpenChange={setShowSave}
        footer={
          <>
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => setShowSave(false)}
            >
              Cancel
            </button>
            <button
              className="admin-primary-button"
              type="button"
              disabled={pending}
              onClick={() => void saveView()}
            >
              Save view
            </button>
          </>
        }
      >
        <label className="tux-report-dialog-label">
          View name
          <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {localError ? <InlineError>{localError}</InlineError> : null}
      </AdminDialog>
      <AdminDialog
        open={showTarget}
        title="Configure report target"
        description="Targets are tracked per shop and period."
        onOpenChange={setShowTarget}
        footer={
          <>
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => setShowTarget(false)}
            >
              Cancel
            </button>
            <button
              className="admin-primary-button"
              type="button"
              disabled={pending}
              onClick={() => void saveTarget()}
            >
              Save target
            </button>
          </>
        }
      >
        <div className="tux-report-target-form">
          <label>
            Metric
            <select
              value={targetMetric}
              onChange={(e) => setTargetMetric(e.target.value as ReportTargetRow['metric'])}
            >
              <option value="NET_SALES">Net sales (EGP)</option>
              <option value="ORDER_COUNT">Order count</option>
              <option value="FOOD_COST_PERCENT">Food cost percentage (%)</option>
              <option value="WASTE">Waste cost (EGP)</option>
            </select>
          </label>
          <label>
            From{' '}
            <input
              type="date"
              value={targetStart}
              onChange={(e) => setTargetStart(e.target.value)}
            />
          </label>
          <label>
            To{' '}
            <input type="date" value={targetEnd} onChange={(e) => setTargetEnd(e.target.value)} />
          </label>
          <label>
            Value{' '}
            <input
              inputMode="decimal"
              value={targetAmount}
              placeholder="Enter target"
              onChange={(e) => setTargetAmount(e.target.value)}
            />
          </label>
          {localError ? <InlineError>{localError}</InlineError> : null}
        </div>
      </AdminDialog>
    </section>
  );
}
