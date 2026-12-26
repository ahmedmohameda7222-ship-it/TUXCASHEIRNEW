import type { EmployeeDetail, StaffCommandResult } from '@tux/admin-contracts';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { useRecordPanelTabs } from '../components/layout/recordPanelTabs';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { AdminTabs } from '../components/navigation/AdminTabs';
import { useShopScope } from '../shops/ShopScopeProvider';
import { useAdminSession } from '../auth/useAdminSession';
import { adminFetch } from '../lib/adminApi';
import { isPendingApprovalResult } from '../lib/retainedCommandIds';
import { OwnerProfiles } from './OwnerProfiles';
import { EmployeeDetailPage, type StaffDetailSection } from './EmployeeDetailPage';
import { parseStaffMoneyMinor } from './staffMoney';
import { useStaff, type StaffApiCommandDraft } from './useStaff';
import './staff.css';

export const STAFF_PIN_PATTERN = /^\d{4,12}$/;
export const cairoDate = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
export function staffSectionFromSearch(search: string): StaffDetailSection {
  const section = new URLSearchParams(search).get('section');
  return section === 'attendance' || section === 'pay' ? section : 'profile';
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message.replaceAll('_', ' ') : 'Could not save. Try again.';
}
export function assertApplied(result: StaffCommandResult) {
  if (!result.ok || isPendingApprovalResult(result))
    throw new Error('Change not applied. Retry safely.');
  return result;
}
function pendingEmployee(search: string, shopId?: string) {
  const p = new URLSearchParams(search);
  const id = p.get('pendingEmployee');
  return id && p.get('pendingShop') === shopId && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}
export function StaffPage() {
  const { scope, principal } = useShopScope();
  const session = useAdminSession();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [location, navigate] = useLocation();
  const search = useSearch();
  const owners = location === '/staff/owners';
  const selectedId = owners ? null : detailIdFromPath(location, '/staff');
  const section = staffSectionFromSearch(search);
  const staff = useStaff(shopId, selectedId);
  const [filter, setFilter] = useState('');
  const [pendingId, setPendingId] = useState<string | null>(() => pendingEmployee(search, shopId));
  const [createOpen, setCreateOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(''),
    [phone, setPhone] = useState(''),
    [pin, setPin] = useState(''),
    [confirmPin, setConfirmPin] = useState(''),
    [actorPin, setActorPin] = useState('');
  const [payType, setPayType] = useState<'HOURLY' | 'PER_SHIFT'>('HOURLY'),
    [rate, setRate] = useState(''),
    [payDay, setPayDay] = useState('');
  const completed = { pin: useRef(false), pay: useRef(false), pinId: useRef(crypto.randomUUID()) };
  const inFlight = useRef(false);
  useEffect(() => {
    setFilter('');
    setPendingId(pendingEmployee(search, shopId));
    setCreateOpen(false);
  }, [shopId]);
  const all = staff.workspaceQuery.data?.employees.rows ?? [],
    employees = all.filter((row) => row.role !== 'OWNER');
  const visible = employees.filter((e) =>
    `${e.displayName} ${e.phone ?? ''}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const detail =
    staff.detailQuery.data?.id === selectedId && staff.detailQuery.data.role !== 'OWNER'
      ? staff.detailQuery.data
      : undefined;
  const panel = useRecordPanelTabs(
    owners ? undefined : shopId,
    selectedId,
    (detail ?? employees.find((row) => row.id === selectedId))?.displayName ?? null,
    (id) => navigate(id ? detailPath('/staff', id) : '/staff'),
  );
  const canManage = principal.role === 'OWNER' && principal.permissions.includes('staff.manage'),
    canPay = principal.permissions.includes('staff.payments');
  async function verified(draft: StaffApiCommandDraft) {
    return assertApplied(await staff.command.mutateAsync(draft));
  }
  async function verifiedSensitive(draft: StaffApiCommandDraft, ownerPin: string) {
    return assertApplied(await staff.sensitiveCommand.mutateAsync({ draft, pin: ownerPin }));
  }
  function clearCreate() {
    setName('');
    setPhone('');
    setPin('');
    setConfirmPin('');
    setActorPin('');
    setRate('');
    setPayDay('');
    setPayType('HOURLY');
    setError(null);
    completed.pin.current = false;
    completed.pay.current = false;
    completed.pinId.current = crypto.randomUUID();
  }
  async function openCreate() {
    if (inFlight.current || !shopId) return;
    setNotice(null);
    setError(null);
    if (!pendingId) {
      clearCreate();
      setCreateOpen(true);
      return;
    }
    try {
      setBusy(true);
      const { employee } = await adminFetch<{ employee: EmployeeDetail }>(
        `/api/admin/staff?shopId=${encodeURIComponent(shopId)}&employeeId=${encodeURIComponent(pendingId)}`,
      );
      if (employee.role === 'OWNER' || employee.id !== pendingId)
        throw new Error('invalid employee setup');
      setName(employee.displayName);
      setPhone(employee.phone ?? '');
      completed.pin.current = Boolean(employee.pinConfigured);
      const comp = employee.compensation[0];
      completed.pay.current = Boolean(comp);
      if (comp) {
        setRate((comp.rateMinor / 100).toFixed(2));
        setPayType(comp.compensationType === 'PER_SHIFT' ? 'PER_SHIFT' : 'HOURLY');
        setPayDay(comp.paydayOfMonth ? String(comp.paydayOfMonth) : '');
      }
      setCreateOpen(true);
    } catch (e) {
      setNotice(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const rateMinor = parseStaffMoneyMinor(rate),
    day = Number(payDay);
  const valid =
    name.trim().length > 0 &&
    (completed.pin.current ||
      (STAFF_PIN_PATTERN.test(pin) && pin === confirmPin && STAFF_PIN_PATTERN.test(actorPin))) &&
    (completed.pay.current ||
      (rateMinor !== null && rateMinor > 0 && /^\d{1,2}$/.test(payDay) && day >= 1 && day <= 31));
  async function create() {
    if (!valid || !shopId || inFlight.current || session.state.status !== 'authenticated') return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      // Reauthenticate before creating a record so a mistyped owner PIN cannot leave a partial employee.
      if (!completed.pin.current) await session.reauthenticate(actorPin);
      let id = pendingId;
      if (!id) {
        const result = await verified({
          type: 'employee.create',
          shopId,
          displayName: name.trim(),
          phone: phone.trim() || null,
          hireDate: null,
          notes: null,
          role: 'STAFF',
        });
        if (!result.ok || !result.employeeId) throw new Error('employee creation not confirmed');
        id = result.employeeId;
        setPendingId(id);
        window.history.replaceState(
          window.history.state,
          '',
          `/staff?pendingEmployee=${encodeURIComponent(id)}&pendingShop=${encodeURIComponent(shopId)}`,
        );
      }
      if (!completed.pay.current) {
        await verified({
          type: 'compensation.set',
          employeeId: id,
          shopId,
          compensationType: payType,
          rateMinor,
          effectiveFrom: cairoDate(),
          paydayOfMonth: day,
        });
        completed.pay.current = true;
      }
      if (!completed.pin.current) {
        await verifiedSensitive(
          {
            type: 'employee.pin',
            employeeId: id,
            shopId,
            newPin: pin,
            commandId: completed.pinId.current,
          },
          actorPin,
        );
        completed.pin.current = true;
      }
      setPendingId(null);
      setCreateOpen(false);
      clearCreate();
      window.history.replaceState(window.history.state, '', '/staff');
      navigate(detailPath('/staff', id));
      setNotice('Employee added.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }
  if (!shopId)
    return (
      <PageScaffold title="Staff" description="Staff is unavailable without an active shop." />
    );
  return (
    <PageScaffold
      title="Staff"
      className="admin-staff-page"
      primaryAction={
        !owners && canManage ? (
          <button
            className="admin-primary-button"
            type="button"
            disabled={busy}
            onClick={() => void openCreate()}
          >
            {pendingId ? 'Complete employee setup' : 'Add Employee'}
          </button>
        ) : undefined
      }
    >
      {notice ? (
        <p role="status" className="admin-staff-notice">
          {notice}
        </p>
      ) : null}
      <AdminTabs<'employees' | 'owners'>
        label="Staff workspace"
        value={owners ? 'owners' : 'employees'}
        onChange={(next) => navigate(next === 'owners' ? '/staff/owners' : '/staff')}
        tabs={[
          {
            id: 'employees',
            label: 'Employees',
            content: (
              <ResponsiveMasterDetail
                {...panel}
                className="admin-staff-master-detail"
                listLabel="Employees"
                detailLabel="Employee detail"
                detailActive={selectedId !== null}
                backHref="/staff"
                list={
                  <section className="admin-staff-directory" aria-label="Employees">
                    <div className="admin-staff-directory__toolbar">
                      <label className="admin-field">
                        <span className="sr-only">Search employees</span>
                        <input
                          type="search"
                          placeholder="Search employees"
                          value={filter}
                          onChange={(e) => setFilter(e.target.value)}
                        />
                      </label>
                    </div>
                    {staff.workspaceQuery.isLoading ? (
                      <LoadingState title="Loading employees" />
                    ) : staff.workspaceQuery.isError ? (
                      <ErrorState
                        title="Employees could not be loaded"
                        action={
                          <button
                            className="admin-secondary-button"
                            onClick={() => void staff.workspaceQuery.refetch()}
                          >
                            Retry
                          </button>
                        }
                      />
                    ) : visible.length === 0 ? (
                      <EmptyState
                        title="No employees"
                        description={filter ? 'Try another name.' : 'Add your first employee.'}
                      />
                    ) : (
                      <ul className="admin-staff-list">
                        {visible.map((employee) => (
                          <li key={employee.id}>
                            <button
                              className={
                                employee.id === selectedId
                                  ? 'admin-staff-employee-row is-selected'
                                  : 'admin-staff-employee-row'
                              }
                              type="button"
                              onClick={() => navigate(detailPath('/staff', employee.id))}
                            >
                              <span className="admin-staff-avatar" aria-hidden="true">
                                {employee.displayName
                                  .split(/\s+/)
                                  .slice(0, 2)
                                  .map((p) => p[0])
                                  .join('')
                                  .toUpperCase()}
                              </span>
                              <span className="admin-staff-row-main">
                                <strong>{employee.displayName}</strong>
                                {employee.phone ? <small>{employee.phone}</small> : null}
                              </span>
                              <span className="admin-staff-status">
                                {!employee.active
                                  ? 'Inactive'
                                  : !employee.pinConfigured
                                    ? 'PIN required'
                                    : 'Active'}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {staff.workspaceQuery.data?.employees.nextCursor ? (
                      <p className="admin-staff-muted">
                        Showing loaded employees. Additional records exist.
                      </p>
                    ) : null}
                  </section>
                }
                detail={
                  staff.detailQuery.isLoading ? (
                    <LoadingState title="Loading employee" />
                  ) : staff.detailQuery.isError ? (
                    <ErrorState
                      title="Employee unavailable"
                      action={
                        <button
                          className="admin-secondary-button"
                          onClick={() => void staff.detailQuery.refetch()}
                        >
                          Retry
                        </button>
                      }
                    />
                  ) : detail ? (
                    <EmployeeDetailPage
                      key={detail.id}
                      employee={detail}
                      section={section}
                      onSectionChange={(next) =>
                        navigate(
                          `${detailPath('/staff', detail.id)}${next === 'profile' ? '' : `?section=${next}`}`,
                        )
                      }
                      shopId={shopId}
                      canManage={canManage}
                      canPay={canPay}
                      financeAccounts={staff.workspaceQuery.data?.financeAccounts ?? []}
                      onVerifiedCommand={verified}
                      onSensitiveCommand={verifiedSensitive}
                    />
                  ) : (
                    <EmptyState title="Employee unavailable" />
                  )
                }
              />
            ),
          },
          {
            id: 'owners',
            label: 'Owners',
            content: <OwnerProfiles principal={principal} shopId={shopId} />,
          },
        ]}
      />
      <AdminDialog
        open={createOpen}
        variant="sheet"
        title={pendingId ? 'Complete employee setup' : 'Add Employee'}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setCreateOpen(false);
            setPin('');
            setConfirmPin('');
            setActorPin('');
            if (!pendingId) clearCreate();
          }
        }}
      >
        <form
          className="admin-staff-employee-form"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <label className="admin-field">
            <span>Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Employee name"
              disabled={busy || !!pendingId}
              required
            />
          </label>
          <label className="admin-field">
            <span>Phone (optional)</span>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Phone number"
              disabled={busy || !!pendingId}
            />
          </label>
          {!completed.pin.current ? (
            <>
              <label className="admin-field">
                <span>Employee PIN</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={12}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="4–12 digits"
                  disabled={busy}
                  required
                />
              </label>
              <label className="admin-field">
                <span>Confirm PIN</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={12}
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                  disabled={busy}
                  required
                />
              </label>
              {confirmPin && pin !== confirmPin ? <p role="alert">PINs do not match.</p> : null}
            </>
          ) : null}
          {!completed.pay.current ? (
            <>
              <fieldset className="admin-staff-pay-type">
                <legend>Pay type</legend>
                {(['HOURLY', 'PER_SHIFT'] as const).map((type) => (
                  <label key={type}>
                    <input
                      type="radio"
                      name="pay-type"
                      checked={payType === type}
                      onChange={() => setPayType(type)}
                      disabled={busy}
                    />
                    {type === 'HOURLY' ? 'Hourly' : 'Per shift'}
                  </label>
                ))}
              </fieldset>
              <label className="admin-field">
                <span>Rate (EGP {payType === 'HOURLY' ? '/ hour' : '/ shift'})</span>
                <input
                  inputMode="decimal"
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  placeholder="Amount"
                  disabled={busy}
                  required
                />
              </label>
              <label className="admin-field">
                <span>Pay day of month</span>
                <input
                  inputMode="numeric"
                  value={payDay}
                  onChange={(e) => setPayDay(e.target.value)}
                  placeholder="1–31"
                  disabled={busy}
                  required
                />
              </label>
            </>
          ) : null}
          {!completed.pin.current ? (
            <label className="admin-field">
              <span>Your Admin PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                maxLength={12}
                value={actorPin}
                onChange={(e) => setActorPin(e.target.value.replace(/\D/g, ''))}
                placeholder="Confirm your PIN"
                disabled={busy}
                required
              />
            </label>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
          <div className="admin-dialog__actions">
            <button
              className="admin-secondary-button"
              type="button"
              disabled={busy}
              onClick={() => {
                setCreateOpen(false);
                setPin('');
                setConfirmPin('');
                setActorPin('');
              }}
            >
              Cancel
            </button>
            <button className="admin-primary-button" type="submit" disabled={!valid || busy}>
              {busy ? 'Saving…' : pendingId ? 'Complete setup' : 'Add Employee'}
            </button>
          </div>
        </form>
      </AdminDialog>
    </PageScaffold>
  );
}
