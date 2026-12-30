import type { AdminDeliveryZone, DeliveryZonePoint } from '@tux/admin-contracts';
import { useState, type FormEvent } from 'react';
import { DeliveryBoundaryEditor } from './DeliveryBoundaryEditor';
import { InlineError } from '../components/feedback/AdminStates';
import {
  formatZoneFee,
  zonePayload,
  pinZoneDeletion,
  type DeliveryZoneDraft,
  type ZoneDeletion,
} from './deliveryZone';

export function ZoneEditor({
  zone,
  zones,
  restaurant,
  pending,
  error,
  onSave,
  onCancel,
  onDelete,
  onDirty,
}: {
  zone: AdminDeliveryZone | null;
  zones?: readonly AdminDeliveryZone[];
  restaurant?: DeliveryZonePoint | undefined;
  pending: boolean;
  error: string | null;
  onSave(input: DeliveryZoneDraft): void;
  onCancel(): void;
  onDelete(intent: ZoneDeletion): void;
  onDirty(dirty: boolean): void;
}) {
  // Capture the version being edited: a background refresh must never silently
  // rebase unsaved edits onto a different server version.
  const [original] = useState(zone);
  const [name, setName] = useState(original?.name ?? '');
  const [fee, setFee] = useState(original ? formatZoneFee(original.feeMinor) : '');
  const [active, setActive] = useState(original?.active ?? true);
  const [custom, setCustom] = useState(original?.customFeeAllowed ?? false);
  const [boundary, setBoundary] = useState(original?.boundary ?? null);
  const [validation, setValidation] = useState(false);
  const [boundaryEditing, setBoundaryEditing] = useState(false);
  const draft = zonePayload(
    original,
    name,
    fee,
    active,
    boundary,
    custom || original?.customFeeAllowed ? custom : undefined,
  );
  function updateDirty(nextName: string, nextFee: string, nextActive: boolean) {
    onDirty(
      nextName !== (original?.name ?? '') ||
        nextFee !== (original ? formatZoneFee(original.feeMinor) : '') ||
        nextActive !== (original?.active ?? true) ||
        JSON.stringify(boundary) !== JSON.stringify(original?.boundary ?? null) ||
        custom !== (original?.customFeeAllowed ?? false),
    );
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || boundaryEditing) {
      setValidation(true);
      return;
    }
    onSave(draft);
  }
  return (
    <div className="delivery-zone-editor">
      <header className="delivery-zone-editor__header">
        <h2>{zone ? 'Edit delivery zone' : 'New delivery zone'}</h2>
        <p>Set the area name, delivery fee and availability.</p>
      </header>
      <form className="delivery-zone-form" aria-label="Delivery zone editor" onSubmit={submit}>
        <label className="admin-field">
          <span>Zone name</span>
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              updateDirty(e.target.value, fee, active);
            }}
            required
            disabled={pending}
            placeholder="Area name"
          />
        </label>
        <label className="admin-field">
          <span>{custom ? 'Maximum custom fee (EGP)' : 'Delivery fee (EGP)'}</span>
          <input
            inputMode="decimal"
            value={fee}
            placeholder="0.00"
            onChange={(e) => {
              setFee(e.target.value);
              updateDirty(name, e.target.value, active);
            }}
            required
            disabled={pending}
          />
        </label>
        <label className="delivery-zone-toggle">
          <span>
            <strong>Available for delivery</strong>
            <small>
              Available in Operations. Mapped areas can also be used for online delivery when
              enabled.
            </small>
          </span>
          <input
            type="checkbox"
            checked={active}
            disabled={pending}
            onChange={(e) => {
              setActive(e.target.checked);
              updateDirty(name, fee, e.target.checked);
            }}
          />
        </label>
        {!boundary && (
          <label className="delivery-zone-toggle">
            <span>
              <strong>Custom delivery (POS only)</strong>
              <small>
                Allow the cashier to enter an exceptional delivery fee up to the maximum, only for a
                confirmed location outside mapped coverage.
              </small>
            </span>
            <input
              type="checkbox"
              checked={custom}
              disabled={pending}
              onChange={(e) => {
                setCustom(e.target.checked);
                onDirty(true);
              }}
            />
          </label>
        )}
        {!custom && (
          <DeliveryBoundaryEditor
            value={boundary}
            zones={zones}
            restaurant={restaurant}
            selectedZoneId={original?.id}
            active={active}
            editing={boundaryEditing}
            onEditingChange={setBoundaryEditing}
            draftName={name}
            draftFee={fee}
            disabled={pending}
            onChange={(next) => {
              setBoundary(next);
              onDirty(
                name !== (original?.name ?? '') ||
                  fee !== (original ? formatZoneFee(original.feeMinor) : '') ||
                  active !== (original?.active ?? true) ||
                  JSON.stringify(next) !== JSON.stringify(original?.boundary ?? null),
              );
            }}
          />
        )}
        {validation && !draft ? (
          <InlineError>
            Enter a zone name, a valid non-negative fee, and a valid geographic boundary if
            applicable.
          </InlineError>
        ) : null}
        {error ? <InlineError>{error}</InlineError> : null}
        <footer className="delivery-zone-editor__footer">
          {original ? (
            <button
              className="delivery-zone-delete"
              type="button"
              disabled={pending}
              onClick={() => onDelete(pinZoneDeletion(original))}
            >
              Delete zone
            </button>
          ) : null}
          <div className="admin-actions">
            <button
              type="button"
              className="admin-secondary-button"
              onClick={onCancel}
              disabled={pending}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="admin-primary-button"
              disabled={pending || boundaryEditing}
            >
              {pending ? 'Working…' : 'Save zone'}
            </button>
          </div>
        </footer>
      </form>
    </div>
  );
}
