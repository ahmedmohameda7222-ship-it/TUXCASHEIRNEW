import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import { useRef, useState } from 'react';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { adminFetch } from '../lib/adminApi';
import { useAdminSession } from './useAdminSession';

const PIN_PATTERN = /^\d{4,12}$/;
export function MyProfileDialog({
  principal,
  onClose,
}: {
  principal: AdminSessionPrincipal;
  onClose(): void;
}) {
  const session = useAdminSession();
  const [newPin, setNewPin] = useState('');
  const [repeatPin, setRepeatPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const valid = PIN_PATTERN.test(newPin) && repeatPin === newPin;
  return (
    <AdminDialog
      open
      title="My profile"
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <p className="admin-profile-name">
        <strong>{principal.displayName ?? 'My account'}</strong>
      </p>
      {principal.role === 'OWNER' ? (
        <form
          className="admin-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              inFlight.current ||
              !valid ||
              session.state.status !== 'authenticated' ||
              session.state.session.principal.role !== 'OWNER'
            )
              return;
            inFlight.current = true;
            setBusy(true);
            setError(null);
            try {
              await adminFetch<{ ok: true }>(
                '/api/admin/session',
                { method: 'POST', body: JSON.stringify({ newPin }) },
                session.state.session.csrfToken,
              );
              setNewPin('');
              setRepeatPin('');
              onClose();
              await session.refresh();
            } catch (failure) {
              setError(
                failure instanceof Error
                  ? failure.message.replaceAll('_', ' ')
                  : 'Could not change PIN.',
              );
            } finally {
              inFlight.current = false;
              setBusy(false);
            }
          }}
        >
          <label className="admin-field">
            <span>New PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={12}
              value={newPin}
              onChange={(event) => setNewPin(event.target.value.replace(/\D/g, '').slice(0, 12))}
              disabled={busy}
              required
            />
          </label>
          <label className="admin-field">
            <span>Confirm new PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={12}
              value={repeatPin}
              onChange={(event) => setRepeatPin(event.target.value.replace(/\D/g, '').slice(0, 12))}
              disabled={busy}
              required
            />
          </label>
          <small>Use 4–12 digits. Changing your PIN signs out existing sessions.</small>
          {repeatPin && newPin !== repeatPin ? <p role="status">The PINs do not match.</p> : null}
          {error ? <p role="alert">{error}</p> : null}
          <div className="admin-dialog__actions">
            <button
              type="button"
              className="admin-secondary-button"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </button>
            <button type="submit" className="admin-primary-button" disabled={busy || !valid}>
              {busy ? 'Saving…' : 'Change PIN'}
            </button>
          </div>
        </form>
      ) : (
        <div className="admin-dialog__actions">
          <button className="admin-secondary-button" type="button" onClick={onClose}>
            Close
          </button>
        </div>
      )}
    </AdminDialog>
  );
}
