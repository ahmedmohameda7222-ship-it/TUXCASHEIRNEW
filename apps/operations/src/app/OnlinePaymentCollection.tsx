import { useEffect, useState } from 'react';
import {
  moneyMinor,
  requestedOnlinePaymentMethods,
  paymentMethodAllowedForDeliveryZone,
  type OrderSnapshot,
  type PaymentDraft,
  type PaymentMethod,
} from '@tux/domain';
import type { OperationsOrdersClient } from './sessionClient';
import {
  OnlinePaymentAllocationList,
  OnlinePaymentPlanEditor,
  readOnlinePaymentPlan,
  type OnlinePaymentPlanView,
} from './OnlinePaymentPlan';
import { formatOrderReference } from './ordersView';

export function OnlinePaymentCollection({
  order,
  plan,
  ordersClient,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  readonly order: OrderSnapshot;
  readonly plan?: OnlinePaymentPlanView | undefined;
  readonly ordersClient: OperationsOrdersClient;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onConfirm: (payment: PaymentDraft) => Promise<void>;
}) {
  const original = order.onlinePaymentIntent
    ? readOnlinePaymentPlan(order.onlinePaymentIntent)
    : null;
  const [current, setCurrent] = useState(plan ?? original);
  const [editing, setEditing] = useState(false);
  const [methods, setMethods] = useState<readonly PaymentMethod[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [references, setReferences] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let alive = true;
    setMethods(null);
    setFailure(null);
    void ordersClient
      .loadWorkspace('online-collection:' + order.id)
      .then((result) => {
        if (!alive) return;
        if (result.ok)
          setMethods(
            result.value.configuration.paymentMethods.filter((method) =>
              paymentMethodAllowedForDeliveryZone(
                method,
                order.fulfillment.delivery?.zoneId,
                result.value.configuration.settings?.paymentMethodZoneRules,
              ),
            ),
          );
        else setFailure(result.error.message);
      })
      .catch(() => {
        if (alive) setFailure('Payment methods could not be loaded.');
      });
    return () => {
      alive = false;
    };
  }, [ordersClient, order.id, order.fulfillment.delivery?.zoneId, retry]);
  let legs: ReturnType<typeof requestedOnlinePaymentMethods> = [];
  let mappingError: string | null = null;
  if (current && methods)
    try {
      legs = requestedOnlinePaymentMethods(
        {
          requestedTotalMinor: moneyMinor(current.totalMinor),
          paymentPreference:
            current.allocations.length === 2 ? 'MIXED' : current.allocations[0]!.method,
          paymentAllocations: current.allocations.map((row) => ({
            ...row,
            amountMinor: moneyMinor(row.amountMinor),
          })),
        },
        methods,
        order.totalMinor,
      );
    } catch {
      mappingError =
        'The selected payment method is not uniquely available. Change the payment or contact an owner.';
    }
  const canConfirm =
    !!current &&
    legs.length > 0 &&
    legs.every(
      ({ method }) =>
        (!method.requiresReference || !!references[method.id]?.trim()) &&
        (!method.manualConfirmationRequired || confirmed[method.id]),
    );
  async function settle() {
    if (!canConfirm || busy || legs.length === 0) return;
    const [a, b] = legs;
    if (!a) return;
    const payment: PaymentDraft = b
      ? {
          mode: 'SPLIT',
          methodAId: a.method.id,
          amountAMinor: moneyMinor(a.amountMinor),
          methodBId: b.method.id,
          referenceA: references[a.method.id]?.trim() || null,
          referenceB: references[b.method.id]?.trim() || null,
          manualConfirmedA: confirmed[a.method.id] ?? false,
          manualConfirmedB: confirmed[b.method.id] ?? false,
        }
      : {
          mode: 'SINGLE',
          methodId: a.method.id,
          cashReceivedMinor: a.method.logicType === 'CASH' ? moneyMinor(a.amountMinor) : null,
          reference: references[a.method.id]?.trim() || null,
          manualConfirmed: confirmed[a.method.id] ?? false,
        };
    await onConfirm(payment);
  }
  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className="board-confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="online-collection-title"
      >
        <header>
          <div>
            <p className="eyebrow">{formatOrderReference(order)}</p>
            <h2 id="online-collection-title">Collect payment</h2>
          </div>
        </header>
        <p className="board-note">
          Confirm the actual amount received only after collection or courier settlement.
        </p>
        {current ? (
          <OnlinePaymentAllocationList plan={current} />
        ) : (
          <p role="alert">This order has no valid payment plan.</p>
        )}
        {editing && current ? (
          <OnlinePaymentPlanEditor
            plan={current}
            busy={busy}
            onChange={(allocations) => {
              setCurrent({ ...current, allocations });
              setReferences({});
              setConfirmed({});
            }}
            onCancel={() => setEditing(false)}
          />
        ) : current ? (
          <button
            type="button"
            className="board-secondary-button"
            disabled={busy}
            onClick={() => setEditing(true)}
          >
            Edit payment
          </button>
        ) : null}
        {failure ? (
          <p role="alert">
            {failure}{' '}
            <button
              type="button"
              className="board-quiet-button"
              onClick={() => setRetry((value) => value + 1)}
            >
              Retry
            </button>
          </p>
        ) : methods === null ? (
          <p role="status">Loading payment methods…</p>
        ) : null}
        {mappingError ? <p role="alert">{mappingError}</p> : null}
        {legs
          .filter(({ method }) => method.requiresReference || method.manualConfirmationRequired)
          .map(({ method }) => (
            <div key={method.id} className="online-payment-edit-fields">
              {method.requiresReference ? (
                <label>
                  {method.displayName} reference
                  <input
                    value={references[method.id] ?? ''}
                    onChange={(event) =>
                      setReferences((previous) => ({
                        ...previous,
                        [method.id]: event.target.value,
                      }))
                    }
                    disabled={busy}
                  />
                </label>
              ) : null}
              {method.manualConfirmationRequired ? (
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed[method.id] ?? false}
                    onChange={(event) =>
                      setConfirmed((previous) => ({
                        ...previous,
                        [method.id]: event.target.checked,
                      }))
                    }
                    disabled={busy}
                  />{' '}
                  {method.displayName} payment verified
                </label>
              ) : null}
            </div>
          ))}
        {error ? <p role="alert">{error}</p> : null}
        <div className="board-choice-row">
          <button type="button" className="board-quiet-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="board-primary-button"
            disabled={!canConfirm || busy || editing}
            onClick={() => void settle()}
          >
            Confirm received &amp; Mark Done
          </button>
        </div>
      </section>
    </div>
  );
}
