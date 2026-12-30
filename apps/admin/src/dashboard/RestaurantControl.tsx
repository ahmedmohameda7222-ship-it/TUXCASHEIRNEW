import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type {
  RestaurantControlWorkspace,
  AdminSpecialHoursConfiguration,
  AdminWeeklyHoursConfiguration,
  SettingsCommand,
  ShopHoursServiceKind,
} from '@tux/admin-contracts';
import { useAdminSession } from '../auth/useAdminSession';
import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { AdminApiError, adminFetch } from '../lib/adminApi';
import { useUnsavedShopDraft } from '../shops/ShopScopeProvider';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const services: { id: ShopHoursServiceKind; label: string }[] = [
  { id: 'OPEN', label: 'Shop' },
  { id: 'ONLINE', label: 'Online orders' },
  { id: 'DELIVERY', label: 'Delivery' },
];
const serviceLabel = (id: ShopHoursServiceKind) => services.find((s) => s.id === id)?.label ?? id;
type RestaurantCommand = Extract<
  SettingsCommand,
  {
    type:
      | 'shop.identity.update'
      | 'shop.weekly-hours.upsert'
      | 'shop.special-hours.upsert'
      | 'shop.operational-state.update'
      | 'shop.public-delivery-release.update';
  }
>;
type ActionResult = { ok: true } | { ok: false; code: string };
type FormMode = 'identity' | 'weekly' | 'special';
type IdentityFields = { name: string; address: string; phone: string };
type WeeklyFields = {
  serviceKind: ShopHoursServiceKind;
  dayOfWeek: number;
  opensLocal: string;
  closesLocal: string;
  active: boolean;
};
type SpecialFields = {
  serviceKind: ShopHoursServiceKind;
  serviceDate: string;
  closed: boolean;
  opensLocal: string;
  closesLocal: string;
  note: string;
};
// Browser time controls use hours/minutes. Historical second-precision rows
// retain their exact authoritative value until their displayed minute changes.
const time = (v: string | null | undefined) => v?.slice(0, 5) ?? '';
const savedTime = (value: string, previous: string | null | undefined) =>
  previous && time(previous) === value ? previous : value;

function sameWeekly(a: AdminWeeklyHoursConfiguration, b: AdminWeeklyHoursConfiguration) {
  return (
    a.serviceKind === b.serviceKind &&
    a.dayOfWeek === b.dayOfWeek &&
    a.opensLocal === b.opensLocal &&
    a.closesLocal === b.closesLocal &&
    a.active === b.active
  );
}
function sameSpecial(a: AdminSpecialHoursConfiguration, b: AdminSpecialHoursConfiguration) {
  return (
    a.serviceDate === b.serviceDate &&
    a.serviceKind === b.serviceKind &&
    a.closed === b.closed &&
    a.opensLocal === b.opensLocal &&
    a.closesLocal === b.closesLocal &&
    a.note === b.note
  );
}
const weeklyLabel = (row: AdminWeeklyHoursConfiguration) =>
  row.active
    ? `${row.opensLocal.slice(0, 5)}–${row.closesLocal.slice(0, 5)}${row.closesLocal < row.opensLocal ? ' (next day)' : ''}`
    : 'Inactive';
const specialLabel = (row: AdminSpecialHoursConfiguration) =>
  row.closed
    ? 'Closed'
    : `${row.opensLocal?.slice(0, 5)}–${row.closesLocal?.slice(0, 5)}${row.opensLocal && row.closesLocal && row.closesLocal < row.opensLocal ? ' (next day)' : ''}`;

type RestaurantControlProps = { shopId: string; onDirtyChange?(dirty: boolean): void };
export function RestaurantControl(props: RestaurantControlProps) {
  const { state } = useAdminSession();
  if (
    state.status !== 'authenticated' ||
    !state.session.principal.permissions.includes('settings.manage')
  )
    return <p role="alert">Restaurant information unavailable.</p>;
  const principal = state.session.principal;
  const authority = JSON.stringify([
    principal.businessId,
    principal.employeeId,
    principal.role,
    [...principal.permissions].sort(),
    props.shopId,
  ]);
  return <ScopedRestaurantControl key={authority} {...props} authority={authority} />;
}
function ScopedRestaurantControl({
  shopId,
  onDirtyChange,
  authority,
}: RestaurantControlProps & { authority: string }) {
  const session = useAdminSession();
  const cache = useQueryClient();
  const namespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const key = ['admin', 'restaurant-control', namespace, shopId, authority] as const;
  const query = useQuery({
    queryKey: key,
    enabled: session.state.status === 'authenticated',
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      adminFetch<RestaurantControlWorkspace>(
        `/api/admin/settings?shopId=${encodeURIComponent(shopId)}&view=restaurant`,
        { signal },
      ),
  });
  const canRelease =
    session.state.status === 'authenticated' &&
    session.state.session.principal.role === 'OWNER' &&
    session.state.session.principal.permissions.includes('delivery.manage');
  const releaseKey = ['admin', 'public-delivery-release', namespace, shopId, authority] as const;
  const release = useQuery({
    queryKey: releaseKey,
    enabled: canRelease,
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      adminFetch<{ enabled: boolean; version: number }>(
        `/api/admin/settings?shopId=${encodeURIComponent(shopId)}&view=public-delivery-release`,
        { signal },
      ),
  });
  const workspace = query.data?.shop.id === shopId ? query.data : undefined;
  const [mode, setMode] = useState<FormMode | null>(null);
  const [removeException, setRemoveException] = useState(false);
  const [identity, setIdentity] = useState<IdentityFields>({ name: '', address: '', phone: '' });
  const [weekly, setWeekly] = useState<WeeklyFields>({
    serviceKind: 'OPEN',
    dayOfWeek: 0,
    opensLocal: '',
    closesLocal: '',
    active: true,
  });
  const [special, setSpecial] = useState<SpecialFields>({
    serviceKind: 'OPEN',
    serviceDate: '',
    closed: true,
    opensLocal: '',
    closesLocal: '',
    note: '',
  });
  const [base, setBase] = useState<RestaurantControlWorkspace | null>(null);
  const draftVersionStale = base !== null && base.settingsVersion !== workspace?.settingsVersion;
  const [weeklyRow, setWeeklyRow] = useState<AdminWeeklyHoursConfiguration | null>(null);
  const [specialRow, setSpecialRow] = useState<AdminSpecialHoursConfiguration | null>(null);
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  function markDirty(value: boolean) {
    setDirty(value);
    onDirtyChange?.(value);
  }
  useUnsavedShopDraft(dirty);
  const mutation = useMutation({
    mutationFn: async (command: RestaurantCommand) => {
      if (session.state.status !== 'authenticated') throw new Error('Sign in before saving.');
      const result = await adminFetch<ActionResult>(
        '/api/admin/settings',
        { method: 'POST', body: JSON.stringify(command) },
        session.state.session.csrfToken,
      );
      if (!result.ok) throw new Error(result.code);
    },
    onSuccess: async (_result, command) => {
      setNotice('Saved. Updating current values…');
      setError(null);
      markDirty(false);
      setMode(null);
      setBase(null);
      const readKey = command.type === 'shop.public-delivery-release.update' ? releaseKey : key;
      const refreshShell =
        command.type === 'shop.identity.update' || command.type === 'shop.operational-state.update';
      await Promise.all([
        cache.invalidateQueries({ queryKey: readKey, exact: true }),
        ...(command.type === 'shop.identity.update'
          ? [
              cache.invalidateQueries({
                queryKey: ['admin', 'delivery-restaurant', namespace, shopId],
              }),
            ]
          : []),
        ...(refreshShell ? [session.refresh().catch(() => undefined)] : []),
      ]);
      setNotice(
        cache.getQueryState(readKey)?.status === 'success'
          ? 'Saved'
          : 'Saved. Current values could not refresh.',
      );
    },
    onError: (failure) => {
      const code = failure instanceof Error ? failure.message : '';
      setError(
        code.includes('stale')
          ? 'This changed while you were editing. Cancel and reopen to review the current values.'
          : code.includes('restaurant_publication_unavailable')
            ? 'No published restaurant configuration is available. Nothing was changed.'
            : 'Could not save. Your changes are still here.',
      );
    },
    onSettled: () => {
      busyRef.current = false;
    },
  });
  function send(command: RestaurantCommand) {
    if (
      busyRef.current ||
      !workspace ||
      query.isError ||
      draftVersionStale ||
      (command.type === 'shop.public-delivery-release.update' &&
        (release.isError || !release.data || command.expectedVersion !== release.data.version)) ||
      (command.type !== 'shop.public-delivery-release.update' &&
        command.expectedSettingsVersion !== workspace.settingsVersion)
    )
      return;
    busyRef.current = true;
    setNotice(null);
    setError(null);
    mutation.mutate(command);
  }
  function begin(next: FormMode) {
    if (!workspace || mutation.isPending) return false;
    setBase(workspace);
    setMode(next);
    markDirty(false);
    setError(null);
    setNotice(null);
    return true;
  }
  function editIdentity() {
    if (begin('identity') && workspace)
      setIdentity({
        name: workspace.shop.name,
        address: workspace.shop.address ?? '',
        phone: workspace.shop.contactPhone ?? '',
      });
  }
  function editWeekly(row: AdminWeeklyHoursConfiguration | null) {
    if (!begin('weekly')) return;
    setWeeklyRow(row);
    setWeekly(
      row
        ? {
            serviceKind: row.serviceKind,
            dayOfWeek: row.dayOfWeek,
            opensLocal: time(row.opensLocal),
            closesLocal: time(row.closesLocal),
            active: row.active,
          }
        : { serviceKind: 'OPEN', dayOfWeek: 0, opensLocal: '', closesLocal: '', active: true },
    );
  }
  function editSpecial(row: AdminSpecialHoursConfiguration | null) {
    if (!begin('special')) return;
    setSpecialRow(row);
    setSpecial(
      row
        ? {
            serviceKind: row.serviceKind,
            serviceDate: row.serviceDate,
            closed: row.closed,
            opensLocal: time(row.opensLocal),
            closesLocal: time(row.closesLocal),
            note: row.note ?? '',
          }
        : {
            serviceKind: 'OPEN',
            serviceDate: '',
            closed: true,
            opensLocal: '',
            closesLocal: '',
            note: '',
          },
    );
  }
  function cancel() {
    setMode(null);
    setBase(null);
    markDirty(false);
    setError(null);
  }
  function saveIdentity() {
    if (!base) return;
    const s = base.shop;
    send({
      type: 'shop.identity.update',
      publishRestaurant: true,
      shopId,
      name: identity.name.trim(),
      address: identity.address.trim() || null,
      contactPhone: identity.phone.trim() || null,
      latitude: s.latitude,
      longitude: s.longitude,
      expectedSettingsVersion: base.settingsVersion,
      expectedIdentity: {
        name: s.name,
        address: s.address,
        contactPhone: s.contactPhone,
        latitude: s.latitude,
        longitude: s.longitude,
      },
    });
  }
  function saveWeekly() {
    if (!base) return;
    const r = weeklyRow;
    send({
      type: 'shop.weekly-hours.upsert',
      publishRestaurant: true,
      shopId,
      hoursId: r?.id ?? null,
      ...weekly,
      opensLocal: savedTime(weekly.opensLocal, r?.opensLocal),
      closesLocal: savedTime(weekly.closesLocal, r?.closesLocal),
      expectedSettingsVersion: base.settingsVersion,
      expectedRow: r
        ? {
            serviceKind: r.serviceKind,
            dayOfWeek: r.dayOfWeek,
            opensLocal: r.opensLocal,
            closesLocal: r.closesLocal,
            active: r.active,
          }
        : null,
    });
  }
  function saveSpecial(active = true) {
    if (!base) return;
    const r = specialRow;
    send({
      type: 'shop.special-hours.upsert',
      publishRestaurant: true,
      shopId,
      hoursId: r?.id ?? null,
      serviceDate: special.serviceDate,
      serviceKind: special.serviceKind,
      closed: special.closed,
      opensLocal: special.closed ? null : savedTime(special.opensLocal, r?.opensLocal),
      closesLocal: special.closed ? null : savedTime(special.closesLocal, r?.closesLocal),
      note: special.note.trim() || null,
      active,
      expectedSettingsVersion: base.settingsVersion,
      expectedRow: r
        ? {
            serviceDate: r.serviceDate,
            serviceKind: r.serviceKind,
            closed: r.closed,
            opensLocal: r.opensLocal,
            closesLocal: r.closesLocal,
            note: r.note,
          }
        : null,
    });
  }
  const busy = mutation.isPending;
  if (query.isPending) return <p role="status">Loading restaurant…</p>;
  if (
    !workspace ||
    (query.error instanceof AdminApiError && [401, 403, 404].includes(query.error.status))
  )
    return (
      <div role="alert">
        <p>Restaurant information unavailable.</p>
        <button
          className="admin-secondary-button"
          type="button"
          onClick={() => void query.refetch()}
        >
          Retry
        </button>
      </div>
    );
  const shop = workspace.shop;
  const live = workspace.publishedRestaurant;
  const identityDiff =
    !live ||
    live.name !== shop.name ||
    live.address !== shop.address ||
    live.contactPhone !== shop.contactPhone;
  const missingWeekly =
    live?.weeklyHours.filter((row) => !workspace.weeklyHours.some((c) => c.id === row.id)) ?? [];
  const missingSpecial =
    live?.specialHours.filter((row) => !workspace.specialHours.some((c) => c.id === row.id)) ?? [];

  const serviceSelect = (
    value: ShopHoursServiceKind,
    onChange: (v: ShopHoursServiceKind) => void,
  ) => (
    <label className="admin-field">
      <span>Applies to</span>
      <select
        value={value}
        onChange={(event) => {
          onChange(event.target.value as ShopHoursServiceKind);
          markDirty(true);
        }}
        disabled={busy}
      >
        {services.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
    </label>
  );
  const actions = (valid: boolean, submit: () => void) => (
    <div className="tux-restaurant-actions">
      <button className="admin-secondary-button" type="button" onClick={cancel} disabled={busy}>
        Cancel
      </button>
      <button
        className="admin-primary-button"
        type="button"
        disabled={!valid || busy || query.isError || draftVersionStale}
        onClick={submit}
      >
        {busy ? 'Saving…' : 'Save'}
      </button>
    </div>
  );
  return (
    <section className="tux-restaurant" aria-label="Restaurant controls">
      <div>
        <h2>{live?.name ?? shop.name}</h2>
        {!live ? <p>Live details unavailable</p> : null}
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {query.isError ? (
        <div role="alert">
          Could not refresh restaurant. Showing last confirmed data; your edits are preserved.{' '}
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => void query.refetch()}
          >
            Retry
          </button>
        </div>
      ) : null}
      {draftVersionStale ? (
        <p role="alert">
          Restaurant changed while editing. Cancel and reopen to review current values.
        </p>
      ) : null}
      {!mode ? (
        <>
          <section className="tux-restaurant-section">
            <h3>Availability</h3>
            <p className="tux-home-status">
              These controls override configured hours. Temporarily closing the shop stops new
              orders; pausing online delivery leaves pickup available. Existing orders remain in
              Operations.
            </p>
            <label className="tux-restaurant-switch">
              <span>Temporarily close shop</span>
              <input
                type="checkbox"
                role="switch"
                checked={shop.temporaryClosed}
                disabled={busy || query.isError || !shop.active}
                onChange={(event) =>
                  send({
                    type: 'shop.operational-state.update',
                    shopId,
                    temporaryClosed: event.target.checked,
                    onlineOrdersPaused: shop.onlineOrdersPaused,
                    expectedSettingsVersion: workspace.settingsVersion,
                  })
                }
              />
            </label>
            {canRelease && (
              <label className="tux-restaurant-switch">
                <span>Pause online delivery</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={release.data ? !release.data.enabled : true}
                  disabled={
                    busy || query.isError || !shop.active || !release.data || release.isError
                  }
                  onChange={(event) => {
                    if (release.data)
                      send({
                        type: 'shop.public-delivery-release.update',
                        shopId,
                        enabled: !event.target.checked,
                        expectedVersion: release.data.version,
                      });
                  }}
                />
              </label>
            )}
            {canRelease && release.isError ? (
              <p role="alert">Delivery availability could not be loaded.</p>
            ) : null}
            <details>
              <summary>Emergency online controls</summary>
              <label className="tux-restaurant-switch">
                <span>Pause all online ordering</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={shop.onlineOrdersPaused}
                  disabled={busy || query.isError || !shop.active}
                  onChange={(event) =>
                    send({
                      type: 'shop.operational-state.update',
                      shopId,
                      temporaryClosed: shop.temporaryClosed,
                      onlineOrdersPaused: event.target.checked,
                      expectedSettingsVersion: workspace.settingsVersion,
                    })
                  }
                />
              </label>
            </details>
          </section>
          <section className="tux-restaurant-section">
            <div className="tux-restaurant-heading">
              <h3>Contact</h3>
              <button
                type="button"
                className="admin-secondary-button"
                onClick={editIdentity}
                disabled={busy}
              >
                Edit
              </button>
            </div>
            <dl>
              <div>
                <dt>Address</dt>
                <dd>{live ? live.address || 'Not set' : 'Unavailable'}</dd>
              </div>
              <div>
                <dt>Phone</dt>
                <dd>{live ? live.contactPhone || 'Not set' : 'Unavailable'}</dd>
              </div>
            </dl>
            {identityDiff ? (
              <p>Configured contact differs from the live publication. Edit and save to publish.</p>
            ) : null}
          </section>
          <section className="tux-restaurant-section">
            <div className="tux-restaurant-heading">
              <h3>Opening hours</h3>
              <button
                type="button"
                className="admin-secondary-button"
                disabled={busy}
                onClick={() => editWeekly(null)}
              >
                Add
              </button>
            </div>
            <p className="tux-home-status">
              Shop hours govern Pickup and Delivery. Online and Delivery hours may further restrict
              availability. Missing days in a configured schedule are closed.
            </p>
            {workspace.weeklyHours.length || missingWeekly.length ? (
              <ul>
                {[...workspace.weeklyHours]
                  .sort(
                    (a, b) =>
                      a.dayOfWeek - b.dayOfWeek || a.serviceKind.localeCompare(b.serviceKind),
                  )
                  .map((row) => {
                    const published = live?.weeklyHours.find((item) => item.id === row.id);
                    const matches = published && sameWeekly(row, published);
                    return (
                      <li key={row.id}>
                        <button
                          className="tux-restaurant-row"
                          type="button"
                          disabled={busy}
                          onClick={() => editWeekly(row)}
                        >
                          <span>
                            <strong>{days[row.dayOfWeek]}</strong>
                            <small>
                              {serviceLabel(row.serviceKind)}
                              {!matches ? ' · Configured not live' : ''}
                            </small>
                            {!matches && published ? (
                              <small>
                                Live: {days[published.dayOfWeek]} {weeklyLabel(published)}
                              </small>
                            ) : null}
                          </span>
                          <span>
                            {weeklyLabel(row)} <span aria-hidden="true">›</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                {missingWeekly.map((row) => (
                  <li key={row.id}>
                    <div className="tux-restaurant-row">
                      <span>
                        <strong>{days[row.dayOfWeek]}</strong>
                        <small>{serviceLabel(row.serviceKind)} · Live only</small>
                      </span>
                      <span>{weeklyLabel(row)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No hours set.</p>
            )}
          </section>
          <section className="tux-restaurant-section">
            <div className="tux-restaurant-heading">
              <h3>Exceptions</h3>
              <button
                type="button"
                className="admin-secondary-button"
                disabled={busy}
                onClick={() => editSpecial(null)}
              >
                Add
              </button>
            </div>
            {workspace.specialHours.length || missingSpecial.length ? (
              <ul>
                {workspace.specialHours.map((row) => {
                  const published = live?.specialHours.find((item) => item.id === row.id);
                  const matches = published && sameSpecial(row, published);
                  return (
                    <li key={row.id}>
                      <button
                        type="button"
                        className="tux-restaurant-row"
                        onClick={() => editSpecial(row)}
                        disabled={busy}
                      >
                        <span>
                          <strong>{row.serviceDate}</strong>
                          <small>
                            {serviceLabel(row.serviceKind)}
                            {row.note ? ` · ${row.note}` : ''}
                            {!matches ? ' · Configured not live' : ''}
                          </small>
                          {!matches && published ? (
                            <small>
                              Live: {published.serviceDate} {specialLabel(published)}
                            </small>
                          ) : null}
                        </span>
                        <span>
                          {specialLabel(row)} <span aria-hidden="true">›</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {missingSpecial.map((row) => (
                  <li key={row.id}>
                    <div className="tux-restaurant-row">
                      <span>
                        <strong>{row.serviceDate}</strong>
                        <small>{serviceLabel(row.serviceKind)} · Live only</small>
                      </span>
                      <span>{specialLabel(row)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No special hours.</p>
            )}
          </section>
        </>
      ) : null}
      {mode === 'identity' ? (
        <section className="admin-form tux-restaurant-section">
          <h3>Edit contact</h3>
          <label className="admin-field">
            <span>Name</span>
            <input
              maxLength={160}
              value={identity.name}
              disabled={busy}
              onChange={(e) => {
                setIdentity({ ...identity, name: e.target.value });
                markDirty(true);
              }}
            />
          </label>
          <label className="admin-field">
            <span>Address</span>
            <textarea
              rows={2}
              maxLength={500}
              value={identity.address}
              disabled={busy}
              onChange={(e) => {
                setIdentity({ ...identity, address: e.target.value });
                markDirty(true);
              }}
            />
          </label>
          <label className="admin-field">
            <span>Phone</span>
            <input
              type="tel"
              maxLength={80}
              value={identity.phone}
              disabled={busy}
              onChange={(e) => {
                setIdentity({ ...identity, phone: e.target.value });
                markDirty(true);
              }}
            />
          </label>
          {actions(Boolean(identity.name.trim()), saveIdentity)}
        </section>
      ) : null}
      {mode === 'weekly' ? (
        <section className="admin-form tux-restaurant-section">
          <h3>{weeklyRow ? 'Edit hours' : 'Add hours'}</h3>
          {serviceSelect(weekly.serviceKind, (v) => setWeekly({ ...weekly, serviceKind: v }))}
          <label className="admin-field">
            <span>Day</span>
            <select
              value={weekly.dayOfWeek}
              disabled={busy}
              onChange={(e) => {
                setWeekly({ ...weekly, dayOfWeek: Number(e.target.value) });
                markDirty(true);
              }}
            >
              {days.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            <span>Opens</span>
            <input
              type="time"
              step="60"
              value={weekly.opensLocal}
              disabled={busy}
              onChange={(e) => {
                setWeekly({ ...weekly, opensLocal: e.target.value });
                markDirty(true);
              }}
            />
          </label>
          <label className="admin-field">
            <span>Closes</span>
            <input
              type="time"
              step="60"
              value={weekly.closesLocal}
              disabled={busy}
              onChange={(e) => {
                setWeekly({ ...weekly, closesLocal: e.target.value });
                markDirty(true);
              }}
            />
          </label>
          <label className="tux-restaurant-switch">
            <span>Active</span>
            <input
              type="checkbox"
              role="switch"
              checked={weekly.active}
              disabled={busy}
              onChange={(e) => {
                setWeekly({ ...weekly, active: e.target.checked });
                markDirty(true);
              }}
            />
          </label>
          {actions(
            Boolean(
              weekly.opensLocal && weekly.closesLocal && weekly.opensLocal !== weekly.closesLocal,
            ),
            saveWeekly,
          )}
        </section>
      ) : null}
      {mode === 'special' ? (
        <section className="admin-form tux-restaurant-section">
          <h3>{specialRow ? 'Edit exception' : 'Add exception'}</h3>
          {serviceSelect(special.serviceKind, (v) => setSpecial({ ...special, serviceKind: v }))}
          <label className="admin-field">
            <span>Date</span>
            <input
              type="date"
              value={special.serviceDate}
              disabled={busy}
              onChange={(e) => {
                setSpecial({ ...special, serviceDate: e.target.value });
                markDirty(true);
              }}
            />
          </label>
          <label className="tux-restaurant-switch">
            <span>Closed all day</span>
            <input
              type="checkbox"
              role="switch"
              checked={special.closed}
              disabled={busy}
              onChange={(e) => {
                setSpecial({ ...special, closed: e.target.checked });
                markDirty(true);
              }}
            />
          </label>
          {!special.closed ? (
            <>
              <label className="admin-field">
                <span>Opens</span>
                <input
                  type="time"
                  step="60"
                  value={special.opensLocal}
                  disabled={busy}
                  onChange={(e) => {
                    setSpecial({ ...special, opensLocal: e.target.value });
                    markDirty(true);
                  }}
                />
              </label>
              <label className="admin-field">
                <span>Closes</span>
                <input
                  type="time"
                  step="60"
                  value={special.closesLocal}
                  disabled={busy}
                  onChange={(e) => {
                    setSpecial({ ...special, closesLocal: e.target.value });
                    markDirty(true);
                  }}
                />
              </label>
            </>
          ) : null}
          <label className="admin-field">
            <span>Note (optional)</span>
            <textarea
              rows={2}
              maxLength={500}
              value={special.note}
              disabled={busy}
              onChange={(e) => {
                setSpecial({ ...special, note: e.target.value });
                markDirty(true);
              }}
            />
          </label>
          {actions(
            Boolean(
              special.serviceDate &&
              (special.closed ||
                (special.opensLocal &&
                  special.closesLocal &&
                  special.opensLocal !== special.closesLocal)),
            ),
            () => saveSpecial(),
          )}
          {specialRow ? (
            <button
              className="admin-destructive-button"
              type="button"
              disabled={busy || query.isError || draftVersionStale}
              onClick={() => setRemoveException(true)}
            >
              Remove exception
            </button>
          ) : null}
        </section>
      ) : null}
      <ConfirmationDialog
        open={removeException}
        title="Remove exception?"
        description="The regular opening hours will apply on this date."
        confirmLabel="Remove"
        cancelLabel="Keep exception"
        destructive
        onConfirm={() => {
          setRemoveException(false);
          saveSpecial(false);
        }}
        onOpenChange={(open) => {
          if (!open) setRemoveException(false);
        }}
      />
    </section>
  );
}
