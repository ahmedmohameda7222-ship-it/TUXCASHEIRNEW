import type {
  EndDayGate,
  EndDayPaymentMethod,
  EndDayReviewedDraft,
  EndDayPreview,
  EndDayVarianceInput,
} from '@tux/application';
import { ZERO_MONEY, type MoneyMinor, type PaymentMethodId } from '@tux/domain';
import { useEffect, useMemo, useState } from 'react';
import { MoneyInput } from './MoneyInput';
import { formatMoneyMinor, resolveOrdersDraftScopeId } from './ordersView';
import type { OperationsEndDayClient } from './sessionClient';

type FlowStage =
  | { readonly kind: 'LOADING' }
  | { readonly kind: 'GATE'; readonly gate: EndDayGate }
  | { readonly kind: 'COUNT'; readonly gate: Extract<EndDayGate, { kind: 'READY' }> }
  | { readonly kind: 'SUMMARY'; readonly preview: EndDayPreview }
  | { readonly kind: 'SYNC_PENDING' }
  | { readonly kind: 'REMOTE_CONFLICT'; readonly message: string };

function actualPayments(
  methods: readonly EndDayPaymentMethod[],
  values: ReadonlyMap<PaymentMethodId, MoneyMinor>,
) {
  return methods.map((method) => ({
    paymentMethodId: method.id,
    actualMinor: values.get(method.id) ?? ZERO_MONEY,
  }));
}

export function EndDayVariance({ value, amount = false }: { value: MoneyMinor; amount?: boolean }) {
  const tone = value < ZERO_MONEY ? 'negative' : value > ZERO_MONEY ? 'positive' : 'neutral';
  const label = tone === 'negative' ? 'Shortfall' : tone === 'positive' ? 'Surplus' : 'Matched';
  return (
    <span
      className={amount ? 'end-day-variance-amount' : 'end-day-variance-label'}
      data-variance={tone}
    >
      {amount ? `${tone === 'positive' ? '+' : ''}${formatMoneyMinor(value)}` : label}
    </span>
  );
}

export function EndDayFlow({
  client,
  onCancel,
  onReturnToOrders,
  onReturnToBoard,
  onClosed,
}: {
  readonly client: OperationsEndDayClient;
  readonly onCancel: () => void;
  readonly onReturnToOrders: () => void;
  readonly onReturnToBoard: () => void;
  readonly onClosed: () => Promise<void>;
}) {
  const draftScopeId = useMemo(() => resolveOrdersDraftScopeId(), []);
  const [stage, setStage] = useState<FlowStage>({ kind: 'LOADING' });
  const [methodIndex, setMethodIndex] = useState(0);
  const [actuals, setActuals] = useState<ReadonlyMap<PaymentMethodId, MoneyMinor>>(new Map());
  const [reasons, setReasons] = useState<ReadonlyMap<PaymentMethodId, string>>(new Map());
  const [reasonCodeIds, setReasonCodeIds] = useState<ReadonlyMap<PaymentMethodId, string>>(
    new Map(),
  );
  const [busy, setBusy] = useState(false);
  const [reviewedDraft, setReviewedDraft] = useState<EndDayReviewedDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadGate(): Promise<void> {
    setBusy(true);
    setError(null);
    setReviewedDraft(null);
    const result = await client.beginEndDay(draftScopeId);
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (result.value.kind === 'READY') {
      setActuals(new Map(result.value.paymentMethods.map((method) => [method.id, ZERO_MONEY])));
      setMethodIndex(0);
      setStage({ kind: 'COUNT', gate: result.value });
      return;
    }
    setStage({ kind: 'GATE', gate: result.value });
  }

  useEffect(() => {
    void loadGate();
  }, [client, draftScopeId]);

  async function discardDraftAndContinue(): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await client.discardDraft(draftScopeId);
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    await loadGate();
  }

  async function discardReviewedDraft(
    gate: Extract<EndDayGate, { kind: 'OTHER_DRAFTS_BLOCKED' }>,
    draft: EndDayReviewedDraft,
  ) {
    setBusy(true);
    setError(null);
    try {
      const result = await client.discardDraft(draft.draftScopeId, {
        businessDayId: gate.businessDayId,
        revision: draft.revision,
        checkoutIntentKey: draft.checkoutIntentKey,
        updatedAt: draft.updatedAt,
      });
      if (!result.ok) {
        setError(result.error.message);
        setReviewedDraft(null);
        return;
      }
      await loadGate();
    } catch {
      setError('Could not confirm the discard. Check the unfinished orders again.');
      setReviewedDraft(null);
    } finally {
      setBusy(false);
    }
  }

  async function revealExpected(gate: Extract<EndDayGate, { kind: 'READY' }>): Promise<void> {
    setBusy(true);
    setError(null);
    const result = await client.previewReconciliation({
      businessDayId: gate.businessDayId,
      draftScopeId,
      actualPayments: actualPayments(gate.paymentMethods, actuals),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setReasons(
      new Map(
        result.value.lines
          .filter((line) => line.differenceMinor !== ZERO_MONEY)
          .map((line) => [line.paymentMethod.id, '']),
      ),
    );
    setReasonCodeIds(
      new Map(
        result.value.lines
          .filter((line) => line.differenceMinor !== ZERO_MONEY)
          .map((line) => [line.paymentMethod.id, '']),
      ),
    );
    setStage({ kind: 'SUMMARY', preview: result.value });
  }

  async function closeBusinessDay(preview: EndDayPreview): Promise<void> {
    const configuredReasonAuthority = preview.cashVarianceReasons.length > 0;
    const varianceReasons: EndDayVarianceInput[] = preview.lines.map((line) => ({
      paymentMethodId: line.paymentMethod.id,
      reason:
        line.differenceMinor === ZERO_MONEY || configuredReasonAuthority
          ? null
          : (reasons.get(line.paymentMethod.id) ?? ''),
      ...(line.differenceMinor !== ZERO_MONEY && configuredReasonAuthority
        ? { reasonCodeId: reasonCodeIds.get(line.paymentMethod.id) ?? '' }
        : {}),
    }));
    setBusy(true);
    setError(null);
    const result = await client.closeDay({
      businessDayId: preview.businessDayId,
      draftScopeId,
      actualPayments: preview.lines.map((line) => ({
        paymentMethodId: line.paymentMethod.id,
        actualMinor: line.actualMinor,
      })),
      varianceReasons,
      ...(preview.purchaseProjection ? { purchaseProjection: preview.purchaseProjection } : {}),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (result.value.syncIssue) {
      setStage({ kind: 'REMOTE_CONFLICT', message: result.value.syncIssue });
      return;
    }
    if (result.value.syncPending) {
      setStage({ kind: 'SYNC_PENDING' });
      return;
    }
    await onClosed();
  }

  return (
    <div className="end-day-backdrop" role="presentation">
      <section
        className="end-day-flow"
        role="dialog"
        aria-modal="true"
        aria-labelledby="end-day-title"
        aria-busy={busy}
      >
        <header className="end-day-heading">
          <div>
            <p className="eyebrow">Business Day close</p>
            <h2 id="end-day-title">End Day</h2>
          </div>
          {stage.kind !== 'REMOTE_CONFLICT' && stage.kind !== 'SYNC_PENDING' && (
            <button type="button" className="quiet-action" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          )}
        </header>

        {stage.kind === 'SYNC_PENDING' && (
          <div className="end-day-blocked" role="status">
            <h3>End Day saved on this device</h3>
            <p>
              Your reconciliation and sales are safely saved, waiting for synchronization. A new
              Business Day cannot start until the server confirms the close.
            </p>
            <button type="button" className="primary-action" onClick={() => void onClosed()}>
              Return to sign-in
            </button>
          </div>
        )}
        {stage.kind === 'REMOTE_CONFLICT' && (
          <div className="end-day-blocked" role="alert">
            <h3>Owner reconciliation required</h3>
            <p>{stage.message}</p>
            <button type="button" className="primary-action" onClick={() => void onClosed()}>
              Return to sign-in
            </button>
          </div>
        )}
        {stage.kind === 'LOADING' ? (
          <p className="end-day-muted">Checking local Business Day…</p>
        ) : null}

        {stage.kind === 'GATE' && stage.gate.kind === 'ACTIVE_ORDERS_BLOCKED' ? (
          <div className="end-day-blocked">
            <h3>Resolve Active orders first</h3>
            <p>
              {(
                stage.gate.activeOrderLabels ??
                stage.gate.activeOrderNos.map((number) => `#${number}`)
              ).join(', ')}{' '}
              still need Done or Cancel before reconciliation can start.
            </p>
            <button type="button" className="primary-action" onClick={onReturnToBoard}>
              Go to Orders Board
            </button>
          </div>
        ) : null}

        {stage.kind === 'GATE' && stage.gate.kind === 'PARKED_DRAFTS_BLOCKED' ? (
          <div className="end-day-blocked">
            <h3>Resolve parked orders first</h3>
            <p>
              {stage.gate.parkedDraftCount} parked order
              {stage.gate.parkedDraftCount === 1 ? '' : 's'} must be restored or explicitly
              discarded from Orders before End Day can continue.
            </p>
            <button type="button" className="primary-action" onClick={onReturnToOrders}>
              Review Parked Orders
            </button>
          </div>
        ) : null}

        {stage.kind === 'GATE' && stage.gate.kind === 'OTHER_DRAFTS_BLOCKED' ? (
          <div className="end-day-blocked">
            <h3>Unfinished orders in another workspace</h3>
            <p>
              Resolve these orders in their original tabs first. If a tab is already closed and
              cannot be restored, review and explicitly discard its unfinished draft here. No saved
              order will be deleted.
            </p>
            <ul className="end-day-other-drafts">
              {stage.gate.otherDrafts.map((draft, index) => (
                <li key={draft.draftScopeId}>
                  <strong>Unfinished order {index + 1}</strong>
                  <span>
                    {new Intl.DateTimeFormat('en-EG', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                      timeZone: 'Africa/Cairo',
                    }).format(new Date(draft.updatedAt))}
                  </span>
                  <p>
                    {draft.items.length
                      ? draft.items.map((item) => `${item.quantity}× ${item.name}`).join(', ')
                      : 'Customer details or notes only'}
                  </p>
                  {reviewedDraft?.draftScopeId === draft.draftScopeId ? (
                    <>
                      <p role="status">
                        Only proceed if the original tab is closed. Permanently discard this
                        unfinished draft?
                      </p>
                      <div className="end-day-choice-actions">
                        <button
                          type="button"
                          className="end-day-secondary-action"
                          disabled={busy}
                          onClick={() => setReviewedDraft(null)}
                        >
                          Keep draft
                        </button>
                        <button
                          type="button"
                          className="end-day-danger-action"
                          disabled={busy}
                          onClick={() =>
                            void discardReviewedDraft(
                              stage.gate as Extract<EndDayGate, { kind: 'OTHER_DRAFTS_BLOCKED' }>,
                              reviewedDraft,
                            )
                          }
                        >
                          Confirm discard
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="end-day-secondary-action"
                      disabled={busy}
                      onClick={() => setReviewedDraft(draft)}
                    >
                      Review discard
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="primary-action"
              disabled={busy}
              onClick={() => void loadGate()}
            >
              {busy ? 'Checking…' : 'Check again'}
            </button>
          </div>
        ) : null}

        {stage.kind === 'GATE' && stage.gate.kind === 'UNFINISHED_DRAFT' ? (
          <div className="end-day-blocked">
            <h3>You have an unfinished order.</h3>
            <p>End Day will never silently discard the current order draft.</p>
            <div className="end-day-choice-actions">
              <button type="button" className="end-day-secondary-action" onClick={onReturnToOrders}>
                Return to Order
              </button>
              <button
                type="button"
                className="end-day-danger-action"
                disabled={busy}
                onClick={() => void discardDraftAndContinue()}
              >
                {busy ? 'Discarding…' : 'Discard Draft & Continue'}
              </button>
            </div>
          </div>
        ) : null}

        {stage.kind === 'COUNT' ? (
          <div className="end-day-count">
            {stage.gate.paymentMethods.length === 0 ? (
              <div className="end-day-blocked">
                <h3>Reconciliation configuration is unavailable</h3>
                <p>At least one active reconciliation payment method is required.</p>
              </div>
            ) : (
              (() => {
                const method = stage.gate.paymentMethods[methodIndex];
                if (method === undefined) return null;
                const last = methodIndex === stage.gate.paymentMethods.length - 1;
                return (
                  <>
                    <div className="end-day-step-meta">
                      <span>
                        Count {methodIndex + 1} of {stage.gate.paymentMethods.length}
                      </span>
                      <strong>{method.label}</strong>
                    </div>
                    <h3>Enter actual {method.label}</h3>
                    <p className="end-day-muted">
                      Count what is actually present. Expected values remain hidden until every
                      actual amount is submitted.
                    </p>
                    <MoneyInput
                      id={`end-day-actual-${method.id}`}
                      label={`Actual ${method.label}`}
                      value={actuals.get(method.id) ?? ZERO_MONEY}
                      disabled={busy}
                      onCommit={(value) => {
                        setActuals((current) => {
                          const next = new Map(current);
                          next.set(method.id, value);
                          return next;
                        });
                      }}
                    />
                    <div className="end-day-navigation-actions">
                      {methodIndex === 0 ? (
                        <span />
                      ) : (
                        <button
                          type="button"
                          className="end-day-secondary-action"
                          disabled={busy}
                          onClick={() => setMethodIndex((index) => index - 1)}
                        >
                          Back
                        </button>
                      )}
                      <button
                        type="button"
                        className="primary-action"
                        disabled={busy}
                        onClick={() => {
                          if (last) void revealExpected(stage.gate);
                          else setMethodIndex((index) => index + 1);
                        }}
                      >
                        {busy ? 'Checking…' : last ? 'Reveal Reconciliation' : 'Next'}
                      </button>
                    </div>
                  </>
                );
              })()
            )}
          </div>
        ) : null}

        {stage.kind === 'SUMMARY' ? (
          <div className="end-day-summary">
            <div>
              <p className="eyebrow">Final Closing Summary</p>
              <h3>Review before closing</h3>
              <p className="end-day-muted">
                A reason is required for every difference. Closing records the day locally; no cloud
                connection or printing is needed.
              </p>
            </div>

            <section aria-labelledby="end-day-orders-summary">
              <h4 id="end-day-orders-summary">Orders</h4>
              <div className="end-day-summary-totals">
                <div>
                  <span>Completed</span>
                  <strong>{stage.preview.completedCount}</strong>
                </div>
                <div>
                  <span>Cancelled</span>
                  <strong>{stage.preview.cancelledCount}</strong>
                </div>
                <div>
                  <span>Returned</span>
                  <strong>{stage.preview.returnedCount}</strong>
                </div>
              </div>
            </section>

            <section aria-labelledby="end-day-payments-summary">
              <h4 id="end-day-payments-summary">Payments</h4>
              <div className="end-day-reconciliation-lines">
                {stage.preview.lines.map((line) => (
                  <article className="end-day-reconciliation-line" key={line.paymentMethod.id}>
                    <header>
                      <strong>{line.paymentMethod.label}</strong>
                      <EndDayVariance value={line.differenceMinor} />
                    </header>
                    <dl>
                      <div>
                        <dt>Expected</dt>
                        <dd>{formatMoneyMinor(line.expectedMinor)}</dd>
                      </div>
                      <div>
                        <dt>Counted</dt>
                        <dd>{formatMoneyMinor(line.actualMinor)}</dd>
                      </div>
                      <div>
                        <dt>Difference</dt>
                        <dd>
                          <EndDayVariance value={line.differenceMinor} amount />
                        </dd>
                      </div>
                    </dl>
                    {line.differenceMinor === ZERO_MONEY ? null : stage.preview.cashVarianceReasons
                        .length > 0 ? (
                      <label htmlFor={`end-day-reason-${line.paymentMethod.id}`}>
                        Variance reason
                        <select
                          id={`end-day-reason-${line.paymentMethod.id}`}
                          value={reasonCodeIds.get(line.paymentMethod.id) ?? ''}
                          disabled={busy}
                          onChange={(event) => {
                            const value = event.target.value;
                            setReasonCodeIds((current) => {
                              const next = new Map(current);
                              next.set(line.paymentMethod.id, value);
                              return next;
                            });
                          }}
                        >
                          <option value="">Select reason</option>
                          {stage.preview.cashVarianceReasons.map((reason) => (
                            <option key={reason.id} value={reason.id}>
                              {reason.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <label htmlFor={`end-day-reason-${line.paymentMethod.id}`}>
                        Variance reason
                        <textarea
                          id={`end-day-reason-${line.paymentMethod.id}`}
                          rows={2}
                          maxLength={500}
                          value={reasons.get(line.paymentMethod.id) ?? ''}
                          disabled={busy}
                          onChange={(event) => {
                            const value = event.target.value;
                            setReasons((current) => {
                              const next = new Map(current);
                              next.set(line.paymentMethod.id, value);
                              return next;
                            });
                          }}
                        />
                      </label>
                    )}
                  </article>
                ))}
              </div>
            </section>

            <section aria-labelledby="end-day-expenses-summary">
              <h4 id="end-day-expenses-summary">Expenses</h4>
              <div className="end-day-summary-totals">
                <div>
                  <span>Total Expenses</span>
                  <strong>{formatMoneyMinor(stage.preview.totalExpensesMinor)}</strong>
                </div>
                <div>
                  <span>Cash Expenses</span>
                  <strong>{formatMoneyMinor(stage.preview.cashExpensesMinor)}</strong>
                </div>
              </div>
            </section>

            <div className="end-day-navigation-actions">
              <button
                type="button"
                className="end-day-secondary-action"
                disabled={busy}
                onClick={() => {
                  const gate: Extract<EndDayGate, { kind: 'READY' }> = {
                    kind: 'READY',
                    businessDayId: stage.preview.businessDayId,
                    paymentMethods: stage.preview.lines.map((line) => line.paymentMethod),
                  };
                  setMethodIndex(0);
                  setStage({ kind: 'COUNT', gate });
                }}
              >
                Back
              </button>
              <button
                type="button"
                className="primary-action"
                disabled={
                  busy ||
                  stage.preview.lines.some((line) => {
                    if (line.differenceMinor === ZERO_MONEY) return false;
                    if (stage.preview.cashVarianceReasons.length > 0) {
                      return (reasonCodeIds.get(line.paymentMethod.id)?.trim().length ?? 0) === 0;
                    }
                    return (reasons.get(line.paymentMethod.id)?.trim().length ?? 0) === 0;
                  })
                }
                onClick={() => void closeBusinessDay(stage.preview)}
              >
                {busy ? 'Closing locally…' : 'Close Business Day'}
              </button>
            </div>
          </div>
        ) : null}

        {error === null ? null : (
          <p className="form-error end-day-error" role="alert">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
