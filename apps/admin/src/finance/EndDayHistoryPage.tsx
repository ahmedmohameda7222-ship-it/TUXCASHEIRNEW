import { useState } from 'react';

import { ErrorState, InlineError, LoadingState } from '../components/feedback/AdminStates';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { formatEgp, parseEgpMinor } from './money';
import { useFinanceOperations } from './useFinanceOperations';

export function EndDayHistoryPage({ shopId, canAdjust }: { shopId: string; canAdjust: boolean }) {
  const operations = useFinanceOperations(shopId, undefined, ['day-history']);
  const history = operations.dayHistoryQuery.data;
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [validation, setValidation] = useState<string | null>(null);
  const [pendingApprovalId, setPendingApprovalId] = useState<string | null>(null);

  function adjust() {
    if (!snapshotId) return;
    try {
      const amountMinor = parseEgpMinor(amount);
      if (amountMinor === 0) throw new Error('Adjustment cannot be zero.');
      if (!reason.trim()) throw new Error('Explain why the adjustment is necessary.');
      if (!/^\d{4,12}$/.test(pin)) throw new Error('PIN re-authentication is required.');
      operations.command.mutate(
        {
          draft: {
            type: 'finance.snapshot.adjust',
            shopId,
            snapshotId,
            amountMinor,
            reason: reason.trim(),
          },
          reauthPin: pin,
        },
        {
          onSuccess: (result) => {
            setPendingApprovalId(
              result['state'] === 'PENDING_APPROVAL' &&
                typeof result['approvalRequestId'] === 'string'
                ? result['approvalRequestId']
                : null,
            );
            setSnapshotId(null);
            setAmount('');
            setReason('');
            setPin('');
            setValidation(null);
          },
        },
      );
    } catch (error) {
      setValidation(error instanceof Error ? error.message : 'Invalid adjustment');
    }
  }
  return (
    <section aria-label="Immutable financial Z history" className="tux-finance-day-history">
      <h2>Financial Z history</h2>
      {pendingApprovalId ? (
        <p role="status" className="admin-field__help">
          Server workflow update required. No adjustment has been posted. Request ID:{' '}
          {pendingApprovalId}
        </p>
      ) : null}
      {operations.dayHistoryQuery.isLoading ? (
        <LoadingState title="Loading finalized days" />
      ) : null}
      {operations.dayHistoryQuery.isError ? (
        <ErrorState
          title="Financial Z history unavailable"
          action={
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => void operations.dayHistoryQuery.refetch()}
            >
              Retry
            </button>
          }
        />
      ) : null}
      {!operations.dayHistoryQuery.isLoading &&
      !operations.dayHistoryQuery.isError &&
      history?.snapshots.length === 0 ? (
        <p>No financial Z snapshots finalized yet.</p>
      ) : null}
      <ul className="tux-finance-ledger-list">
        {(history?.snapshots ?? []).map((snapshot) => {
          const adjustments = (history?.adjustments ?? []).filter(
            (adj) => adj.snapshot_id === snapshot.id,
          );
          const original = snapshot.snapshot.estimatedOperatingProfitMinor;
          const adjustTotal = adjustments.reduce((total, adj) => total + adj.amount_minor, 0);
          return (
            <li key={snapshot.id} className="tux-finance-history-record">
              <div>
                <strong>
                  {new Date(snapshot.finalized_at).toLocaleString('en-EG', {
                    timeZone: 'Africa/Cairo',
                  })}
                </strong>
                <small>
                  Operations Business Day:{' '}
                  {new Date(snapshot.snapshot.startedAt).toLocaleDateString('en-EG')}
                </small>
                <span>Original net sales: {formatEgp(snapshot.snapshot.netSalesMinor)}</span>
                <span>
                  Original operating estimate:{' '}
                  {original === null ? 'Cost data incomplete' : formatEgp(original)}
                </span>
                <dl className="tux-finance-x-grid" aria-label="Frozen financial Z movement classes">
                  {(
                    [
                      ['Opening float', snapshot.snapshot.openingFloatMinor],
                      ['Cash sales', snapshot.snapshot.cashPaymentsMinor],
                      ['Cash refunds', snapshot.snapshot.cashRefundsMinor],
                      ['Pay in', snapshot.snapshot.cashPayInsMinor],
                      ['Pay out', snapshot.snapshot.cashPayOutsMinor],
                      ['Cash expenses', snapshot.snapshot.cashExpensesMinor],
                      ['Bank deposits', snapshot.snapshot.bankDepositsMinor],
                      ['Transfers out', snapshot.snapshot.transfersOutMinor],
                      ['Transfers in', snapshot.snapshot.transfersInMinor],
                      ['Closing cash', snapshot.snapshot.closingCashMinor],
                      ['Closing bank', snapshot.snapshot.closingBankMinor],
                      ['Closing wallet', snapshot.snapshot.closingWalletMinor],
                      ['Pending settlement', snapshot.snapshot.closingPendingSettlementMinor],
                    ] as const
                  ).map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{typeof value === 'number' ? formatEgp(value) : 'Not recorded'}</dd>
                    </div>
                  ))}
                </dl>
                <span>Posted adjustments: {formatEgp(adjustTotal)}</span>
                <strong>
                  Adjusted estimate:{' '}
                  {original === null ? 'Unavailable' : formatEgp(original + adjustTotal)}
                </strong>
                {adjustments.length > 0 ? (
                  <ul>
                    {adjustments.map((entry) => (
                      <li key={entry.id}>
                        {entry.reason}: {formatEgp(entry.amount_minor)}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {canAdjust ? (
                <button
                  type="button"
                  className="admin-secondary-button"
                  onClick={() => setSnapshotId(snapshot.id)}
                >
                  Append correction
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <AdminDialog
        open={snapshotId !== null}
        title="Append financial correction"
        description="The original finalized snapshot cannot be edited. Your reason and adjustment are added as an immutable event."
        variant="sheet"
        onOpenChange={(open) => {
          if (!open) {
            setSnapshotId(null);
            setPin('');
          }
        }}
        footer={
          <>
            <button
              type="button"
              className="admin-secondary-button"
              onClick={() => {
                setSnapshotId(null);
                setPin('');
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="admin-primary-button"
              disabled={operations.command.isPending}
              onClick={adjust}
            >
              Append correction
            </button>
          </>
        }
      >
        <div className="tux-finance-form">
          <label>
            Adjustment amount (EGP, signed)
            <input
              inputMode="decimal"
              value={amount}
              placeholder="0.00"
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            Reason
            <textarea
              rows={3}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <label>
            PIN confirmation
            <input
              type="password"
              autoComplete="off"
              inputMode="numeric"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
          </label>
          {validation ? <InlineError>{validation}</InlineError> : null}
          {operations.command.error ? (
            <InlineError>Adjustment could not be completed. Please retry.</InlineError>
          ) : null}
        </div>
      </AdminDialog>
    </section>
  );
}
