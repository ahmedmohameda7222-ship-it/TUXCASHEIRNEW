import { useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import type { EmployeeDetail, StaffFinanceAccountChoice } from '@tux/admin-contracts';
import { useRef, useState } from 'react';
import { AdminTabs } from '../components/navigation/AdminTabs';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { AttendancePage } from './AttendancePage';
import { StaffPaymentPage } from './StaffPaymentPage';
import type { StaffApiCommandDraft } from './useStaff';
export type StaffDetailSection = 'profile' | 'attendance' | 'pay';
const PIN = /^\d{4,12}$/;
function errorText(error: unknown) {
  return error instanceof Error ? error.message.replaceAll('_', ' ') : 'Could not save. Try again.';
}
type Linked = Extract<EmployeeDetail['operationsIdentities'][number], { kind: 'LINKED' }>;
export function EmployeeDetailPage({
  employee,
  section,
  onSectionChange,
  shopId,
  canManage,
  canPay,
  financeAccounts,
  onVerifiedCommand,
  onSensitiveCommand,
}: {
  employee: EmployeeDetail;
  section: StaffDetailSection;
  onSectionChange(section: StaffDetailSection): void;
  shopId: string;
  canManage: boolean;
  canPay: boolean;
  financeAccounts: readonly StaffFinanceAccountChoice[];
  onVerifiedCommand(command: StaffApiCommandDraft): Promise<unknown>;
  onSensitiveCommand(command: StaffApiCommandDraft): Promise<unknown>;
}) {
  const [name, setName] = useState(employee.displayName),
    [phone, setPhone] = useState(employee.phone ?? '');
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false),
    [profileError, setProfileError] = useState<string | null>(null),
    [profileSaved, setProfileSaved] = useState(false);
  const [mode, setMode] = useState<'pin' | 'status' | 'restore' | 'provision' | null>(null),
    [pin, setPin] = useState(''),
    [repeatPin, setRepeatPin] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  useUnsavedShopDraft(profileOpen || profileBusy || mode !== null || busy);
  const pinId = useRef(crypto.randomUUID());
  const lock = useRef(false);
  const isEmployee = employee.role !== 'OWNER';
  const inactive = employee.operationsIdentities.find(
    (i): i is Linked => i.kind === 'LINKED' && i.shopId === shopId && !i.workerActive,
  );
  const setupRequired = employee.operationsIdentities.some(
    (i) => i.kind === 'SETUP_REQUIRED' && i.shopId === shopId,
  );
  function clear() {
    setMode(null);
    setPin('');
    setRepeatPin('');
    setError(null);
    pinId.current = crypto.randomUUID();
  }
  async function access() {
    if (
      !mode ||
      !isEmployee ||
      !canManage ||
      lock.current ||
      (mode === 'pin' && (!PIN.test(pin) || pin !== repeatPin))
    )
      return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      const command: StaffApiCommandDraft =
        mode === 'pin'
          ? {
              type: 'employee.pin',
              employeeId: employee.id,
              shopId,
              newPin: pin,
              commandId: pinId.current,
            }
          : mode === 'status'
            ? {
                type: employee.active ? 'employee.suspend' : 'employee.reactivate',
                employeeId: employee.id,
                shopId,
                expectedVersion: employee.profileVersion,
              }
            : mode === 'provision' && setupRequired && employee.active && employee.pinConfigured
              ? { type: 'employee.provision-worker', employeeId: employee.id, shopId }
              : inactive && mode === 'restore'
                ? {
                    type: 'employee.reactivate-worker',
                    employeeId: employee.id,
                    shopId,
                    workerId: inactive.workerId,
                    expectedEmployeeCredentialVersion: employee.credentialVersion,
                    expectedWorkerCredentialVersion: inactive.credentialVersion,
                  }
                : { type: 'invalid' };
      if (command.type === 'invalid') throw new Error('Refresh employee access and retry.');
      await onSensitiveCommand(command);
      clear();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <article className="admin-staff-detail" aria-label={`Employee ${employee.displayName}`}>
      <header className="admin-staff-detail__header">
        <span className="admin-staff-avatar" aria-hidden="true">
          {employee.displayName
            .split(/\s+/)
            .slice(0, 2)
            .map((p) => p[0])
            .join('')
            .toUpperCase()}
        </span>
        <div>
          <h2>{employee.displayName}</h2>
          <p>
            {!employee.active ? 'Inactive' : employee.pinConfigured ? 'Active' : 'PIN required'}
          </p>
        </div>
      </header>
      <AdminTabs<StaffDetailSection>
        label="Employee sections"
        value={section}
        onChange={onSectionChange}
        tabs={[
          {
            id: 'profile',
            label: 'Overview',
            content: (
              <div className="admin-staff-detail-body">
                <section className="admin-staff-section">
                  <div className="admin-staff-section-heading">
                    <div>
                      <h3>Contact</h3>
                      {employee.phone ? (
                        <a className="admin-staff-phone" href={`tel:${employee.phone}`}>
                          {employee.phone}
                        </a>
                      ) : (
                        <p className="admin-staff-muted">No phone saved</p>
                      )}
                    </div>
                    {canManage && isEmployee ? (
                      <button
                        className="admin-secondary-button"
                        type="button"
                        onClick={() => {
                          setName(employee.displayName);
                          setPhone(employee.phone ?? '');
                          setProfileError(null);
                          setProfileOpen(true);
                        }}
                      >
                        Edit details
                      </button>
                    ) : null}
                  </div>
                  {profileSaved ? <p role="status">Profile saved.</p> : null}
                </section>
                <section className="admin-staff-section">
                  <h3>Operations access</h3>
                  <p className="admin-staff-muted">
                    {!employee.active
                      ? 'Access inactive'
                      : !employee.pinConfigured
                        ? 'Set an employee PIN to enable access.'
                        : inactive
                          ? 'Access needs to be restored.'
                          : setupRequired
                            ? 'Operations access not enabled.'
                            : employee.operationsIdentities.some(
                                  (i) =>
                                    i.kind === 'LINKED' && i.shopId === shopId && i.workerActive,
                                )
                              ? 'Ready'
                              : 'Operations access unavailable.'}
                  </p>
                  {canManage && isEmployee ? (
                    <div className="admin-staff-actions">
                      <button className="admin-secondary-button" onClick={() => setMode('pin')}>
                        Reset employee PIN
                      </button>
                      {setupRequired && employee.active && employee.pinConfigured ? (
                        <button
                          className="admin-secondary-button"
                          onClick={() => setMode('provision')}
                        >
                          Enable Operations access
                        </button>
                      ) : null}
                      {inactive && employee.active ? (
                        <button
                          className="admin-secondary-button"
                          onClick={() => setMode('restore')}
                        >
                          Restore access
                        </button>
                      ) : null}
                      <button
                        className={
                          employee.active
                            ? 'admin-secondary-button admin-staff-danger'
                            : 'admin-secondary-button'
                        }
                        onClick={() => setMode('status')}
                      >
                        {employee.active ? 'Deactivate employee' : 'Reactivate employee'}
                      </button>
                    </div>
                  ) : null}
                </section>
              </div>
            ),
          },
          {
            id: 'attendance',
            label: 'Attendance',
            content: (
              <AttendancePage
                employee={employee}
                shopId={shopId}
                canManage={canManage && isEmployee}
                onVerifiedCommand={onVerifiedCommand}
              />
            ),
          },
          {
            id: 'pay',
            label: 'Payroll',
            content: (
              <StaffPaymentPage
                employee={employee}
                shopId={shopId}
                financeAccounts={financeAccounts}
                canPay={canPay && isEmployee}
                canManage={canManage && isEmployee}
                onVerifiedCommand={onVerifiedCommand}
                onSensitiveCommand={onSensitiveCommand}
              />
            ),
          },
        ]}
      />
      <AdminDialog
        open={profileOpen}
        variant="sheet"
        title="Edit employee"
        onOpenChange={(open) => {
          if (!profileBusy) setProfileOpen(open);
        }}
      >
        <form
          className="admin-staff-employee-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (profileBusy || !name.trim()) return;
            setProfileBusy(true);
            setProfileError(null);
            setProfileSaved(false);
            try {
              await onVerifiedCommand({
                type: 'employee.update',
                employeeId: employee.id,
                shopId,
                expectedVersion: employee.profileVersion,
                displayName: name.trim(),
                phone: phone.trim() || null,
                hireDate: employee.hireDate,
                notes: employee.notes,
              });
              setProfileSaved(true);
              setProfileOpen(false);
            } catch (e) {
              setProfileError(errorText(e));
            } finally {
              setProfileBusy(false);
            }
          }}
        >
          <label className="admin-field">
            <span>Name</span>
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setProfileSaved(false);
              }}
              disabled={profileBusy}
              required
            />
          </label>
          <label className="admin-field">
            <span>Phone (optional)</span>
            <input
              type="tel"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setProfileSaved(false);
              }}
              placeholder="Phone number"
              disabled={profileBusy}
            />
          </label>
          {profileError ? <p role="alert">{profileError}</p> : null}

          <button
            className="admin-primary-button"
            type="submit"
            disabled={
              profileBusy ||
              !name.trim() ||
              (name.trim() === employee.displayName && (phone.trim() || null) === employee.phone)
            }
          >
            {profileBusy ? 'Saving…' : 'Save changes'}
          </button>
        </form>{' '}
      </AdminDialog>
      <AdminDialog
        open={mode !== null}
        variant="sheet"
        title={
          mode === 'pin'
            ? 'Reset employee PIN'
            : mode === 'provision'
              ? 'Enable Operations access'
              : mode === 'restore'
                ? 'Restore employee access'
                : employee.active
                  ? 'Deactivate employee'
                  : 'Reactivate employee'
        }
        destructive={mode === 'status' && employee.active}
        onOpenChange={(open) => {
          if (!open && !busy) clear();
        }}
      >
        <form
          className="admin-staff-employee-form"
          onSubmit={(e) => {
            e.preventDefault();
            void access();
          }}
        >
          {mode === 'pin' ? (
            <>
              <label className="admin-field">
                <span>New employee PIN</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={12}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  required
                  disabled={busy}
                />
              </label>
              <label className="admin-field">
                <span>Confirm PIN</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={12}
                  value={repeatPin}
                  onChange={(e) => setRepeatPin(e.target.value.replace(/\D/g, ''))}
                  required
                  disabled={busy}
                />
              </label>
            </>
          ) : null}

          {error ? <p role="alert">{error}</p> : null}
          <div className="admin-dialog__actions">
            <button
              className="admin-secondary-button"
              type="button"
              disabled={busy}
              onClick={clear}
            >
              Cancel
            </button>
            <button
              className={
                mode === 'status' && employee.active
                  ? 'admin-destructive-button'
                  : 'admin-primary-button'
              }
              type="submit"
              disabled={busy || (mode === 'pin' && (!PIN.test(pin) || pin !== repeatPin))}
            >
              {busy ? 'Saving…' : mode === 'pin' ? 'Reset PIN' : 'Confirm'}
            </button>
          </div>
        </form>
      </AdminDialog>
    </article>
  );
}
