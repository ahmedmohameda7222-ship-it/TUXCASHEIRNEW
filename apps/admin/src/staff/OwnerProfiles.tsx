import type { AdminSessionPrincipal, OwnerProfile, StaffCommandResult } from '@tux/admin-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useAdminSession } from '../auth/useAdminSession';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { adminFetch, AdminApiError } from '../lib/adminApi';

const PIN_PATTERN = /^\d{4,12}$/;
const readableErrors: Record<string, string> = {
  pin_already_in_use:
    'This PIN is already used by another active Admin account. Choose a different PIN.',
  last_owner_required: 'At least one owner with a working Admin login must remain.',
  stale_employee: 'This profile changed. Close this dialog and refresh the owner list.',
  invalid_pin: 'Your Admin PIN could not be verified.',
  owner_access_forbidden: 'Only an existing owner can manage owner logins.',
  owner_self_removal_forbidden: 'Ask another owner to remove your access.',
};

export function mayRemoveOwner(
  owners: readonly OwnerProfile[],
  actorId: string,
  target: OwnerProfile,
): boolean {
  return (
    target.active &&
    target.employeeId !== actorId &&
    owners.some(
      (owner) => owner.employeeId !== target.employeeId && owner.active && owner.loginConfigured,
    )
  );
}

export function OwnerProfiles({
  principal,
  shopId,
}: {
  principal: AdminSessionPrincipal;
  shopId: string;
}) {
  const session = useAdminSession();
  const queryClient = useQueryClient();
  const key = [
    'admin',
    'staff',
    shopId,
    'owners',
    principal.businessId,
    principal.employeeId,
  ] as const;
  const query = useQuery({
    queryKey: key,
    enabled: principal.role === 'OWNER',
    queryFn: () =>
      adminFetch<{ owners: OwnerProfile[] }>(
        `/api/admin/staff?shopId=${encodeURIComponent(shopId)}&view=owners`,
      ),
  });
  const [dialog, setDialog] = useState<'add' | OwnerProfile | null>(null);
  const [ownPinOpen, setOwnPinOpen] = useState(false);
  const [ownPinBusy, setOwnPinBusy] = useState(false);
  const [ownPinError, setOwnPinError] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [newPin, setNewPin] = useState('');
  const [repeatPin, setRepeatPin] = useState('');
  const [actorPin, setActorPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const commandId = useRef('');
  const inFlight = useRef(false);
  const owners = query.data?.owners ?? [];

  const mutation = useMutation({
    mutationFn: async () => {
      if (session.state.status !== 'authenticated' || !dialog) throw new Error('session_required');
      const intentId = commandId.current;
      await session.reauthenticate(actorPin);
      const draft =
        dialog === 'add'
          ? {
              type: 'owner.create',
              shopId,
              displayName: displayName.trim(),
              newPin,
              commandId: intentId,
            }
          : {
              type: 'owner.remove',
              shopId,
              employeeId: dialog.employeeId,
              expectedVersion: dialog.profileVersion,
              commandId: intentId,
            };
      const result = await adminFetch<StaffCommandResult>(
        '/api/admin/staff',
        { method: 'POST', body: JSON.stringify(draft) },
        session.state.session.csrfToken,
      );
      if (!result.ok) throw new Error(result.code);
      return result;
    },
    onSuccess: async () => {
      setNotice(
        dialog === 'add'
          ? 'Owner login created.'
          : 'Owner access removed. Previous activity is kept.',
      );
      clearDialog();
      await queryClient.invalidateQueries({ queryKey: ['admin', 'staff', shopId] });
    },
    onError: (failure) => {
      const code =
        failure instanceof AdminApiError
          ? failure.errorCode
          : failure instanceof Error
            ? failure.message
            : '';
      setError(
        readableErrors[code] ??
          'Could not save this owner profile. Retry or refresh the owner list.',
      );
      if (failure instanceof AdminApiError && failure.status < 500)
        commandId.current = crypto.randomUUID();
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });
  function clearDialog() {
    setDialog(null);
    setDisplayName('');
    setNewPin('');
    setRepeatPin('');
    setActorPin('');
    setError(null);
  }
  function openDialog(mode: 'add' | OwnerProfile) {
    clearDialog();
    setNotice(null);
    commandId.current = crypto.randomUUID();
    setDialog(mode);
  }
  function changeIntent() {
    commandId.current = crypto.randomUUID();
    setError(null);
  }
  const valid =
    PIN_PATTERN.test(actorPin) &&
    (dialog === 'add'
      ? displayName.trim().length > 0 && PIN_PATTERN.test(newPin) && newPin === repeatPin
      : dialog !== null && mayRemoveOwner(owners, principal.employeeId, dialog));
  if (principal.role !== 'OWNER') return null;
  return (
    <section className="admin-owner-profiles" aria-label="Owner logins">
      <header className="admin-owner-profiles__header">
        <div>
          <h2>
            {query.isSuccess
              ? `${owners.filter((owner) => owner.active).length} active owners`
              : 'Owners'}
          </h2>
        </div>
        <button type="button" className="admin-primary-button" onClick={() => openDialog('add')}>
          Add owner
        </button>
      </header>
      {notice ? <p role="status">{notice}</p> : null}
      {query.isLoading ? (
        <p role="status">Loading owner logins…</p>
      ) : query.isError ? (
        <div role="alert">
          <p>Owner logins could not be loaded.</p>
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => void query.refetch()}
          >
            Retry
          </button>
        </div>
      ) : owners.length === 0 ? (
        <p>No owner profiles available.</p>
      ) : (
        <ul className="admin-owner-profiles__list">
          {owners.map((owner) => (
            <li key={owner.employeeId}>
              <div>
                <strong>
                  {owner.displayName}
                  {owner.employeeId === principal.employeeId ? ' (You)' : ''}
                </strong>
                <small>
                  {owner.active
                    ? owner.loginConfigured
                      ? 'Admin access active'
                      : 'PIN required'
                    : 'Access removed'}
                </small>
              </div>
              {owner.employeeId === principal.employeeId ? (
                <button
                  type="button"
                  className="admin-secondary-button"
                  onClick={() => {
                    clearDialog();
                    setOwnPinError(null);
                    setOwnPinOpen(true);
                  }}
                >
                  My profile
                </button>
              ) : null}
              {mayRemoveOwner(owners, principal.employeeId, owner) ? (
                <button
                  type="button"
                  className="admin-secondary-button"
                  aria-label={`Remove owner ${owner.displayName}`}
                  onClick={() => openDialog(owner)}
                >
                  Remove access
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <AdminDialog
        open={ownPinOpen}
        title="My profile"
        onOpenChange={(open) => {
          if (!open && !ownPinBusy) {
            setOwnPinOpen(false);
            clearDialog();
          }
        }}
      >
        <p>
          <strong>
            {principal.displayName ??
              owners.find((o) => o.employeeId === principal.employeeId)?.displayName ??
              'Owner'}
          </strong>
        </p>
        <form
          className="admin-staff-employee-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              ownPinBusy ||
              !PIN_PATTERN.test(actorPin) ||
              !PIN_PATTERN.test(newPin) ||
              newPin !== repeatPin ||
              session.state.status !== 'authenticated'
            )
              return;
            setOwnPinBusy(true);
            setOwnPinError(null);
            try {
              await adminFetch<{ ok: true }>(
                '/api/admin/session',
                { method: 'POST', body: JSON.stringify({ currentPin: actorPin, newPin }) },
                session.state.session.csrfToken,
              );
              clearDialog();
              setOwnPinOpen(false);
              await session.refresh();
            } catch (failure) {
              setOwnPinError(
                failure instanceof Error
                  ? failure.message.replaceAll('_', ' ')
                  : 'Could not change PIN.',
              );
            } finally {
              setOwnPinBusy(false);
            }
          }}
        >
          <label className="admin-field">
            <span>Current PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              maxLength={12}
              value={actorPin}
              onChange={(e) => setActorPin(e.target.value.replace(/\D/g, ''))}
              required
              disabled={ownPinBusy}
            />
          </label>
          <label className="admin-field">
            <span>New PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={12}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
              required
              disabled={ownPinBusy}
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
              onChange={(e) => setRepeatPin(e.target.value.replace(/\D/g, ''))}
              required
              disabled={ownPinBusy}
            />
          </label>
          {ownPinError ? <p role="alert">{ownPinError}</p> : null}
          <div className="admin-dialog__actions">
            <button
              className="admin-secondary-button"
              type="button"
              disabled={ownPinBusy}
              onClick={() => {
                clearDialog();
                setOwnPinOpen(false);
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="admin-primary-button"
              disabled={
                ownPinBusy ||
                !PIN_PATTERN.test(actorPin) ||
                !PIN_PATTERN.test(newPin) ||
                repeatPin !== newPin ||
                newPin === actorPin
              }
            >
              {ownPinBusy ? 'Saving…' : 'Change PIN'}
            </button>
          </div>
        </form>
      </AdminDialog>
      <AdminDialog
        open={dialog !== null}
        title={dialog === 'add' ? 'Add owner' : 'Remove owner access'}
        destructive={dialog !== null && dialog !== 'add'}
        description={
          dialog === 'add'
            ? 'All owners have the same Admin permissions.'
            : dialog
              ? `Remove ${dialog.displayName}’s access. Their previous activity and purchases will stay in the records.`
              : ''
        }
        onOpenChange={(open) => {
          if (!open && !inFlight.current) clearDialog();
        }}
      >
        <form
          className="admin-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || inFlight.current) return;
            inFlight.current = true;
            setError(null);
            mutation.mutate();
          }}
        >
          {dialog === 'add' ? (
            <>
              <label className="admin-field">
                <span>Owner name</span>
                <input
                  value={displayName}
                  maxLength={160}
                  disabled={mutation.isPending}
                  onChange={(event) => {
                    setDisplayName(event.target.value);
                    changeIntent();
                  }}
                  autoComplete="off"
                  required
                />
              </label>
              <label className="admin-field">
                <span>New owner PIN</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  disabled={mutation.isPending}
                  value={newPin}
                  onChange={(event) => {
                    setNewPin(event.target.value.replace(/\D/g, '').slice(0, 12));
                    changeIntent();
                  }}
                  required
                />
              </label>
              <label className="admin-field">
                <span>Repeat new owner PIN</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  disabled={mutation.isPending}
                  value={repeatPin}
                  onChange={(event) =>
                    setRepeatPin(event.target.value.replace(/\D/g, '').slice(0, 12))
                  }
                  required
                />
              </label>
              {repeatPin && newPin !== repeatPin ? (
                <p role="alert">The PINs do not match.</p>
              ) : null}
            </>
          ) : null}
          <label className="admin-field">
            <span>Your Admin PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              disabled={mutation.isPending}
              value={actorPin}
              onChange={(event) => setActorPin(event.target.value.replace(/\D/g, '').slice(0, 12))}
              required
            />
          </label>
          {error ? <p role="alert">{error}</p> : null}
          <div className="admin-dialog__actions">
            <button
              type="button"
              className="admin-secondary-button"
              disabled={mutation.isPending}
              onClick={clearDialog}
            >
              Cancel
            </button>
            <button
              type="submit"
              className={dialog === 'add' ? 'admin-primary-button' : 'admin-destructive-button'}
              disabled={!valid || mutation.isPending}
            >
              {mutation.isPending
                ? 'Saving…'
                : dialog === 'add'
                  ? 'Create owner login'
                  : 'Remove access'}
            </button>
          </div>
        </form>
      </AdminDialog>
    </section>
  );
}
