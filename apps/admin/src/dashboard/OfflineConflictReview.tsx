import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AdminOfflineConflict,
  OfflineConflictCountAllocation,
  OfflineConflictDecision,
  ResolveOfflineConflictInput,
  ResolveOfflineConflictResult,
} from '@tux/admin-contracts';
import { useAdminSession } from '../auth/useAdminSession';
import { useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { createRetainedCommandIds } from '../lib/retainedCommandIds';
import { adminFetch, AdminApiError } from '../lib/adminApi';
import { formatEgp } from '../finance/money';

const decisions: Record<
  OfflineConflictDecision,
  { title: string; description: string; attestation: string }
> = {
  CONFIRM_CANONICAL: {
    title: 'Confirm server record',
    description:
      'Choose only if the server outcome matches what physically happened at the restaurant.',
    attestation: 'I verified that the canonical outcome matches what actually happened.',
  },
  CONFIRM_LOCAL_SALE: {
    title: 'Confirm physical sale and payment',
    description:
      'Choose only if the recorded sale and tender are real, and the stock used by this sale has not already been counted as depleted.',
    attestation:
      'I verified the physical sale, tender and stock; this depletion has not already been counted.',
  },
  CONFIRM_LOCAL_SALE_FROM_COUNT: {
    title: 'Confirm sale using an existing stock count',
    description:
      'Choose only if a genuine prior count or adjustment already included depletion from this sale. Attribute the exact existing quantities below.',
    attestation:
      'I verified the physical sale and tender, and that the selected actual count records already account for this depletion.',
  },
};
const errors: Record<string, string> = {
  permission_forbidden: 'Only an authorized owner may resolve this conflict.',
  owner_access_forbidden: 'Only an authorized owner may resolve this conflict.',
  conflict_not_found: 'This conflict is no longer available. Refresh Home.',
  conflict_already_resolved: 'Another owner already resolved this conflict. Refresh Home.',
  evidence_not_ready: 'The terminal original outcome has not arrived yet.',
  evidence_changed:
    'New terminal evidence arrived. Refresh and verify the updated outcome before deciding.',
  decision_not_available:
    'This decision is no longer available. Refresh and review the current facts.',
  invalid_resolution_note: 'Enter a resolution note (1–500 characters).',
  command_id_conflict:
    'The submitted command no longer matches this decision. Refresh before trying again.',
  stock_reconciliation_required:
    'Stock does not reconcile with the recorded sale. Verify actual stock; do not create an artificial adjustment.',
  canonical_state_changed: 'The canonical record changed. Refresh and review it again.',
  payment_mapping_required: 'The payment mapping must be verified before resolving this sale.',
  reconciliation_required: 'The relevant cash and payment reconciliation must be verified first.',
  invalid_count_allocation:
    'The selected count quantities do not exactly match the recorded sale. Review the current evidence.',
  count_allocation_conflict:
    'A selected count record has changed or already been attributed. Refresh and review the current records.',
};
function errorMessage(error: unknown) {
  return error instanceof AdminApiError
    ? (errors[error.errorCode] ??
        'Resolution was not confirmed. Refresh the facts and retry the same decision.')
    : 'Resolution was not confirmed. Refresh the facts and retry the same decision.';
}
function dateTime(value: string) {
  return new Date(value).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Africa/Cairo',
  });
}
function date(value: string) {
  return new Date(value + 'T12:00:00Z').toLocaleDateString('en-GB', {
    dateStyle: 'medium',
    timeZone: 'Africa/Cairo',
  });
}
function outcome(value: string | null) {
  const labels: Record<string, string> = {
    ACTIVE: 'Active',
    DONE: 'Done',
    CANCELLED: 'Cancelled',
    RETURNED: 'Returned',
  };
  return value === null ? 'Unavailable' : (labels[value] ?? value);
}
function orderLabel(c: AdminOfflineConflict) {
  return c.displayOrderNo === null ? 'Order number unavailable' : 'Order #' + c.displayOrderNo;
}
function kindLabel(c: AdminOfflineConflict) {
  return c.kind === 'STOCK_SHORTAGE' ? 'Stock discrepancy' : 'Order outcome discrepancy';
}

/** Exact base-unit amount; never implicitly round a quantity. */
export function parseCountMicros(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  try {
    const micros = BigInt(match[1]!) * 1000000n + BigInt((match[2] ?? '').padEnd(6, '0'));
    return micros > 0n && micros <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(micros) : null;
  } catch {
    return null;
  }
}
function formatMicros(micros: number) {
  const amount = BigInt(micros);
  const fraction = (amount % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (amount / 1000000n).toString() + (fraction ? '.' + fraction : '');
}
export function countAllocations(
  conflict: Pick<AdminOfflineConflict, 'inventoryRequirements'>,
  amounts: Readonly<Record<string, string>>,
): OfflineConflictCountAllocation[] | null {
  if (conflict.inventoryRequirements.length === 0) return null;
  const allocations: OfflineConflictCountAllocation[] = [],
    seen = new Set<string>();
  for (const requirement of conflict.inventoryRequirements) {
    let total = 0n;
    for (const candidate of requirement.candidates) {
      if (seen.has(candidate.movementId)) return null;
      seen.add(candidate.movementId);
      const value = amounts[candidate.movementId]?.trim();
      if (!value) continue;
      const quantityMicros = parseCountMicros(value);
      if (quantityMicros === null || quantityMicros > candidate.remainingMicros) return null;
      total += BigInt(quantityMicros);
      if (total > BigInt(requirement.requiredMicros)) return null;
      allocations.push({ movementId: candidate.movementId, quantityMicros });
    }
    if (total !== BigInt(requirement.requiredMicros)) return null;
  }
  if (Object.entries(amounts).some(([id, value]) => value.trim() && !seen.has(id))) return null;
  return allocations;
}
async function noteDigest(note: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(note));
  return [...new Uint8Array(hash)].map((v) => v.toString(16).padStart(2, '0')).join('');
}
type DetailProps = {
  shopId: string;
  stale: boolean;
  refreshing: boolean;
  onRefresh(): void;
  onDirtyChange(dirty: boolean): void;
  onBusyChange(busy: boolean): void;
  onResolved(id: string): void;
};
function ConflictDetail({
  conflict,
  shopId,
  stale,
  refreshing,
  onRefresh,
  onDirtyChange,
  onBusyChange,
  onResolved,
}: DetailProps & { conflict: AdminOfflineConflict }) {
  const session = useAdminSession(),
    client = useQueryClient();
  const [decision, setDecision] = useState<OfflineConflictDecision | null>(null),
    [note, setNote] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [verifiedEvidence, setVerifiedEvidence] = useState<string | null>(null),
    [amounts, setAmounts] = useState<Record<string, string>>({}),
    [confirmOpen, setConfirmOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const busyRef = useRef(false);
  const evidence = JSON.stringify(conflict);
  const previousEvidence = useRef(evidence);
  useEffect(() => {
    if (previousEvidence.current !== evidence) {
      previousEvidence.current = evidence;
      setConfirmed(false);
      setConfirmOpen(false);
    }
  }, [evidence]);
  const principal =
    session.state.status === 'authenticated' ? session.state.session.principal : null;
  const namespace = principal
    ? principal.businessId + ':' + principal.employeeId
    : 'unauthenticated';
  const commands = useMemo(() => createRetainedCommandIds(namespace), [namespace]);
  const dirty = Boolean(decision || note.trim() || Object.values(amounts).some((v) => v.trim()));
  useUnsavedShopDraft(dirty || busy);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    onBusyChange(busy);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);
  const available =
    conflict.status === 'UNRESOLVED' && conflict.localRevision !== null && !stale
      ? conflict.availableDecisions
      : [];
  const chosen = decision !== null && available.includes(decision);
  const allocations =
    decision === 'CONFIRM_LOCAL_SALE_FROM_COUNT' ? countAllocations(conflict, amounts) : [];
  const canSubmit =
    chosen &&
    confirmed &&
    verifiedEvidence === evidence &&
    note.trim().length > 0 &&
    note.trim().length <= 500 &&
    allocations !== null &&
    !busy &&
    !refreshing;
  function choose(value: OfflineConflictDecision) {
    setDecision(value);
    setConfirmed(false);
    setError(null);
    setAmounts({});
  }
  async function resolve() {
    if (
      !canSubmit ||
      !decision ||
      conflict.localRevision === null ||
      allocations === null ||
      busyRef.current ||
      session.state.status !== 'authenticated'
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setConfirmOpen(false);
    const scope = shopId + ':offline-conflict:' + conflict.id;
    try {
      const intent = {
        decision,
        expectedLocalRevision: conflict.localRevision,
        countAllocations: allocations,
        noteHash: await noteDigest(note.trim()),
      };
      const input: ResolveOfflineConflictInput = {
        shopId,
        conflictId: conflict.id,
        decision,
        expectedLocalRevision: conflict.localRevision,
        note: note.trim(),
        countAllocations: allocations,
        commandId: commands.forIntent(scope, intent),
      };
      const result = await adminFetch<ResolveOfflineConflictResult>(
        '/api/admin/reports',
        { method: 'POST', body: JSON.stringify({ view: 'resolve-offline-conflict', ...input }) },
        session.state.session.csrfToken,
      );
      if (result.ok !== true || result.conflictId !== conflict.id)
        throw new Error('conflict_scope_mismatch');
      commands.complete(scope, intent);
      onDirtyChange(false);
      onResolved(conflict.id);
      void client.invalidateQueries({ queryKey: ['admin'] });
    } catch (failure) {
      setError(errorMessage(failure));
      if (failure instanceof AdminApiError && failure.status === 409) setConfirmed(false);
      onRefresh();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="tux-restaurant-section tux-conflict-detail" aria-label="Conflict details">
      <div>
        <h3>{orderLabel(conflict)}</h3>
        <p>{kindLabel(conflict)}</p>
      </div>
      <dl className="tux-conflict-facts">
        <div>
          <dt>Business day</dt>
          <dd>
            {conflict.businessDayDate ? date(conflict.businessDayDate) : 'Date unavailable'} ·{' '}
            {conflict.dayClosed ? 'Closed' : 'Not confirmed closed'}
          </dd>
        </div>
        <div>
          <dt>Detected</dt>
          <dd>{dateTime(conflict.detectedAt)}</dd>
        </div>
        <div>
          <dt>Terminal outcome</dt>
          <dd>{outcome(conflict.localStatus)}</dd>
        </div>
        <div>
          <dt>Server outcome</dt>
          <dd>{outcome(conflict.canonicalStatus)}</dd>
        </div>
        <div>
          <dt>Recorded order total</dt>
          <dd>{conflict.totalMinor === null ? 'Unavailable' : formatEgp(conflict.totalMinor)}</dd>
        </div>
      </dl>
      <details className="tux-conflict-technical">
        <summary>Technical reference</summary>
        <div className="tux-conflict-reference">{conflict.orderId}</div>
        <button
          type="button"
          className="admin-secondary-button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(conflict.orderId);
              setCopyStatus('Reference copied');
            } catch {
              setCopyStatus('Copy unavailable. Select the reference to copy manually.');
            }
          }}
        >
          Copy reference
        </button>
        {copyStatus ? <p role="status">{copyStatus}</p> : null}
      </details>
      <div>
        <h3>Reason</h3>
        <p>{conflict.reason || 'Reason unavailable'}</p>
      </div>
      {conflict.dayClosed && (
        <p className="tux-conflict-warning">
          This business day is closed. Any permitted correction is recorded separately; the original
          close is preserved.
        </p>
      )}
      {stale ? (
        <p role="status">Conflict facts are not current. Refresh before reviewing a decision.</p>
      ) : conflict.status === 'AWAITING_EVIDENCE' ? (
        <p role="status">
          Waiting for the terminal's original outcome. No resolution is available yet.
        </p>
      ) : available.length === 0 ? (
        <p role="status">
          No safe resolution is available yet. Check the original physical outcome and refresh.
        </p>
      ) : (
        <fieldset className="tux-conflict-decisions" disabled={busy}>
          <legend>Owner decision</legend>
          {available.map((value) => (
            <label key={value} className="tux-conflict-option">
              <input
                type="radio"
                name={'conflict-' + conflict.id}
                checked={decision === value}
                onChange={() => choose(value)}
              />
              <span>
                <strong>{decisions[value].title}</strong>
                <small>{decisions[value].description}</small>
              </span>
            </label>
          ))}
          {decision === 'CONFIRM_LOCAL_SALE_FROM_COUNT' && chosen && (
            <div className="tux-conflict-allocations">
              <h4>Attribute existing stock counts</h4>
              <p>
                Enter only quantities already included in a genuine count or adjustment. Each item
                must exactly match the recorded sale.
              </p>
              {conflict.inventoryRequirements.map((requirement) => (
                <div key={requirement.inventoryItemId} className="tux-conflict-allocation">
                  <strong>
                    {requirement.itemName} · required {formatMicros(requirement.requiredMicros)}{' '}
                    {requirement.unitLabel}
                  </strong>
                  {requirement.candidates.length === 0 ? (
                    <p>No attributable count is available.</p>
                  ) : (
                    requirement.candidates.map((candidate) => (
                      <label key={candidate.movementId} className="admin-field">
                        <span>
                          {dateTime(candidate.createdAt)} · available{' '}
                          {formatMicros(candidate.remainingMicros)} {requirement.unitLabel} · #
                          {candidate.movementId.slice(-8)}
                        </span>
                        {candidate.note && <small>{candidate.note}</small>}
                        <input
                          type="text"
                          inputMode="decimal"
                          maxLength={24}
                          placeholder="Quantity"
                          aria-label={
                            requirement.itemName +
                            ' count ' +
                            candidate.movementId.slice(-8) +
                            ' quantity'
                          }
                          value={amounts[candidate.movementId] ?? ''}
                          onChange={(event) => {
                            setAmounts((previous) => ({
                              ...previous,
                              [candidate.movementId]: event.target.value,
                            }));
                            setConfirmed(false);
                          }}
                        />
                      </label>
                    ))
                  )}
                </div>
              ))}
              {allocations === null && (
                <p role="status">Exact matching quantities are required before confirmation.</p>
              )}
            </div>
          )}
          {chosen && (
            <>
              <label className="admin-field tux-conflict-note">
                <span>Resolution note (required)</span>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="Record what you verified."
                />
                <small>{note.trim().length}/500</small>
              </label>
              <label className="tux-conflict-option">
                <input
                  type="checkbox"
                  checked={confirmed && verifiedEvidence === evidence}
                  onChange={(event) => {
                    setConfirmed(event.target.checked);
                    setVerifiedEvidence(event.target.checked ? evidence : null);
                  }}
                />
                <span>{decisions[decision!].attestation}</span>
              </label>
              <button
                type="button"
                className="admin-primary-button"
                disabled={!canSubmit}
                onClick={() => setConfirmOpen(true)}
              >
                {busy ? 'Resolving…' : 'Review and confirm'}
              </button>
            </>
          )}
        </fieldset>
      )}
      {error && (
        <p role="alert" className="tux-conflict-warning">
          {error}
        </p>
      )}
      <button type="button" className="admin-secondary-button" disabled={busy} onClick={onRefresh}>
        Refresh conflict
      </button>
      <ConfirmationDialog
        open={confirmOpen}
        title={decision ? decisions[decision].title + '?' : 'Confirm resolution?'}
        description="The system will verify current records and apply only a permitted resolution. This cannot be undone by changing the note."
        confirmLabel="Confirm resolution"
        cancelLabel="Review again"
        onConfirm={() => void resolve()}
        onOpenChange={setConfirmOpen}
      />
    </section>
  );
}
export function OfflineConflictReview({
  conflicts,
  shopId,
  stale,
  refreshing,
  onRefresh,
  onDirtyChange,
  onBusyChange,
  onResolved,
}: DetailProps & { conflicts: readonly AdminOfflineConflict[] | null }) {
  const [selectedId, setSelectedId] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false),
    [changeTarget, setChangeTarget] = useState<string | null>(null);
  const selected = conflicts?.find((v) => v.id === selectedId) ?? conflicts?.[0] ?? null;
  const dirtyCallback = useMemo(
    () => (value: boolean) => {
      setDirty(value);
      onDirtyChange(value);
    },
    [onDirtyChange],
  );
  const busyCallback = useMemo(
    () => (value: boolean) => {
      setBusy(value);
      onBusyChange(value);
    },
    [onBusyChange],
  );
  return (
    <div className="tux-restaurant tux-conflict-review">
      <div>
        <h2>Offline conflicts</h2>
        <p>Review the terminal evidence against the canonical record.</p>
      </div>
      {notice && (
        <p role="status" className="tux-conflict-success">
          {notice}
        </p>
      )}
      {conflicts === null ? (
        <section className="tux-restaurant-section">
          <p>Conflict information is unavailable.</p>
          <button className="admin-secondary-button" type="button" onClick={onRefresh}>
            Retry
          </button>
        </section>
      ) : conflicts.length === 0 ? (
        <section className="tux-restaurant-section">
          <p>No offline conflicts awaiting review.</p>
        </section>
      ) : (
        <>
          {conflicts.length > 1 && (
            <section className="tux-restaurant-section" aria-label="Conflicts awaiting review">
              {conflicts.map((conflict) => (
                <button
                  key={conflict.id}
                  type="button"
                  className="tux-restaurant-row tux-conflict-queue"
                  aria-pressed={selected?.id === conflict.id}
                  disabled={busy}
                  onClick={() => {
                    if (selected?.id === conflict.id) return;
                    if (dirty) setChangeTarget(conflict.id);
                    else setSelectedId(conflict.id);
                  }}
                >
                  <span>
                    <strong>{orderLabel(conflict)}</strong>
                    <small>{kindLabel(conflict)}</small>
                  </span>
                  <span>{conflict.status === 'AWAITING_EVIDENCE' ? 'Waiting' : 'Review'}</span>
                </button>
              ))}
            </section>
          )}
          {selected && (
            <ConflictDetail
              key={selected.id}
              conflict={selected}
              shopId={shopId}
              stale={stale}
              refreshing={refreshing}
              onRefresh={onRefresh}
              onDirtyChange={dirtyCallback}
              onBusyChange={busyCallback}
              onResolved={(id) => {
                setNotice('Resolution confirmed.');
                onResolved(id);
              }}
            />
          )}
        </>
      )}
      <ConfirmationDialog
        open={changeTarget !== null}
        title="Discard this unsaved review?"
        description="The decision and note have not been submitted."
        confirmLabel="Discard"
        cancelLabel="Keep reviewing"
        destructive
        onConfirm={() => {
          setSelectedId(changeTarget);
          setChangeTarget(null);
        }}
        onOpenChange={(open) => {
          if (!open) setChangeTarget(null);
        }}
      />
    </div>
  );
}
