import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminHomeSnapshot } from '@tux/admin-contracts';
import { businessDayRequiresRecovery } from '@tux/domain';
import { ChartNoAxesColumn, ChevronRight, RefreshCw, Store, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { EmptyState, ErrorState } from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { formatEgp } from '../finance/money';
import { adminFetch } from '../lib/adminApi';
import { useShopScope } from '../shops/ShopScopeProvider';
import { RestaurantControl } from './RestaurantControl';
import { OfflineConflictReview } from './OfflineConflictReview';
import './homeDashboard.css';

const amount = (value: number | null) => (value === null ? 'Unavailable' : formatEgp(value));
const count = (value: number | null) =>
  value === null ? 'Unavailable' : value.toLocaleString('en-EG');
const dateLabel = (date: string) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Cairo',
  });
const timeLabel = (date: string) =>
  new Date(date).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Africa/Cairo',
  });

function Fact({
  label,
  value,
  href,
  primary = false,
}: {
  label: string;
  value: ReactNode;
  href?: string | undefined;
  primary?: boolean;
}) {
  const content = (
    <>
      <span>{label}</span>
      <strong
        data-wide-money={
          typeof value === 'string' && value.startsWith('EGP ') && value.length > 18
            ? 'true'
            : undefined
        }
      >
        {value}
      </strong>
      {href ? <ChevronRight size={16} aria-hidden="true" /> : null}
    </>
  );
  return href ? (
    <Link className={`tux-home-fact${primary ? ' tux-home-fact--primary' : ''}`} href={href}>
      {content}
    </Link>
  ) : (
    <div className={`tux-home-fact${primary ? ' tux-home-fact--primary' : ''}`}>{content}</div>
  );
}
function AttentionRow({
  label,
  value,
  href,
  critical = false,
}: {
  label: string;
  value: number;
  href: string;
  critical?: boolean;
}) {
  return (
    <Link className="tux-home-attention-row" href={href}>
      <span>{label}</span>
      <strong data-tone={critical ? 'critical' : 'warning'}>{count(value)}</strong>
      <ChevronRight size={18} aria-hidden="true" />
    </Link>
  );
}

export function HomeDashboard() {
  const { principal, scope } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const canReport = principal.permissions.includes('reports.view');
  const canFinance = principal.permissions.includes('finance.view');
  const canOrders = principal.permissions.includes('orders.view');
  const canInventory = principal.permissions.includes('inventory.view');
  const canStaff = principal.permissions.includes('staff.view');
  const canRestaurant = Boolean(shopId && principal.permissions.includes('settings.manage'));
  const canReviewConflicts = Boolean(shopId && principal.role === 'OWNER' && canReport);
  const [allPayments, setAllPayments] = useState(false);
  const [panel, setPanel] = useState<'restaurant' | 'conflicts' | 'closed'>('closed');
  const [restaurantDirty, setRestaurantDirty] = useState(false);
  const [conflictDirty, setConflictDirty] = useState(false);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<'restaurant' | 'conflicts' | 'closed' | null>(
    null,
  );
  const restaurantOpen = panel === 'restaurant',
    conflictsOpen = panel === 'conflicts';
  function openPanel(target: 'restaurant' | 'conflicts' | 'closed') {
    if (target === panel || conflictBusy) return;
    if ((restaurantOpen && restaurantDirty) || (conflictsOpen && conflictDirty))
      setConfirmTarget(target);
    else setPanel(target);
  }
  useEffect(() => {
    setPanel('closed');
    setRestaurantDirty(false);
    setConflictDirty(false);
    setConflictBusy(false);
    setConfirmTarget(null);
  }, [shopId]);
  const queryClient = useQueryClient();
  const homeKey = [
    'admin',
    'home',
    'snapshot',
    principal.businessId,
    principal.employeeId,
    shopId,
  ] as const;
  const query = useQuery({
    queryKey: homeKey,
    enabled: Boolean(shopId && canReport),
    queryFn: async ({ signal }) => {
      const data = await adminFetch<AdminHomeSnapshot>(
        `/api/admin/reports?view=home&shopId=${encodeURIComponent(shopId!)}`,
        { signal },
      );
      if (data.ok !== true || data.shopId !== shopId) throw new Error('home_scope_mismatch');
      return data;
    },
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  });
  const data = query.data;
  const conflictScope = principal.businessId + ':' + principal.employeeId + ':' + shopId;
  const lastConflicts = useRef<{
    scope: string;
    conflicts: NonNullable<AdminHomeSnapshot['offlineConflicts']>;
  } | null>(null);
  useEffect(() => {
    if (canReviewConflicts && Array.isArray(data?.offlineConflicts)) {
      lastConflicts.current = { scope: conflictScope, conflicts: data.offlineConflicts };
    }
  }, [canReviewConflicts, conflictScope, data?.offlineConflicts]);
  const conflictUnknown = canReviewConflicts && !Array.isArray(data?.offlineConflicts);
  const conflicts = canReviewConflicts
    ? ((
        data?.offlineConflicts ??
        (lastConflicts.current?.scope === conflictScope ? lastConflicts.current.conflicts : null)
      )?.filter((value) => value.status !== 'RESOLVED') ?? null)
    : null;
  const conflictCount = conflicts?.length ?? 0;
  function onConflictResolved(id: string) {
    queryClient.setQueryData<AdminHomeSnapshot>(homeKey, (previous) =>
      previous
        ? {
            ...previous,
            offlineConflicts: previous.offlineConflicts?.filter((value) => value.id !== id) ?? null,
          }
        : previous,
    );
    void query.refetch();
  }
  const financeLink =
    data?.day && canFinance
      ? `/finance/reconciliation?${new URLSearchParams({ businessDayId: data.day.id, date: data.day.date })}`
      : undefined;
  const previousOpen = Boolean(
    canFinance &&
    data?.day?.status === 'OPEN' &&
    businessDayRequiresRecovery(data.day.startedAt, data.asOf),
  );
  const alerts = data
    ? [
        ...(canOrders
          ? [
              {
                label: 'Online orders waiting',
                value: data.pendingOnlineCount,
                href: '/orders?view=online-requests&status=PENDING',
              },
            ]
          : []),
        ...(canInventory
          ? [
              {
                label: 'Out of stock',
                value: data.outOfStockCount,
                href: '/inventory?stock=out',
                critical: true,
              },
              { label: 'Low stock', value: data.lowStockCount, href: '/inventory?stock=low' },
            ]
          : []),
      ]
    : [];
  const actionable = alerts.filter(
    (a): a is typeof a & { value: number } => a.value !== null && a.value > 0,
  );
  const unknown = alerts.some((a) => a.value === null);
  return (
    <PageScaffold
      title="Home"
      description={[
        principal.shopSummaries?.find((shop) => shop.id === shopId)?.name,
        principal.displayName,
        principal.role === 'OWNER'
          ? 'Owner'
          : principal.role === 'ADMIN'
            ? 'Administrator'
            : principal.role === 'MANAGER'
              ? 'Manager'
              : 'Staff',
      ]
        .filter(Boolean)
        .join(' · ')}
      className="tux-home-page"
      primaryAction={
        data ? (
          <div className="tux-home-freshness">
            <span role="status">
              {query.isError
                ? 'Update failed · last known'
                : query.isFetching
                  ? 'Updating…'
                  : 'Updated'}{' '}
              {timeLabel(data.asOf)}
            </span>
            <button
              type="button"
              className="admin-secondary-button tux-home-refresh"
              aria-label="Refresh Home"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw size={17} aria-hidden="true" />
            </button>
          </div>
        ) : undefined
      }
    >
      <ResponsiveMasterDetail
        className="home-restaurant"
        listLabel="Home"
        detailLabel={conflictsOpen ? 'Offline conflicts' : 'Restaurant'}
        backHref="/"
        detailActive={(restaurantOpen && canRestaurant) || (conflictsOpen && canReviewConflicts)}
        onClosePanel={() => openPanel('closed')}
        detail={
          restaurantOpen && canRestaurant && shopId ? (
            <RestaurantControl key={shopId} shopId={shopId} onDirtyChange={setRestaurantDirty} />
          ) : conflictsOpen && canReviewConflicts && shopId ? (
            <OfflineConflictReview
              key={shopId}
              shopId={shopId}
              conflicts={conflicts}
              stale={query.isError || conflictUnknown}
              refreshing={query.isFetching}
              onRefresh={() => void query.refetch()}
              onDirtyChange={setConflictDirty}
              onBusyChange={setConflictBusy}
              onResolved={onConflictResolved}
            />
          ) : null
        }
        list={
          <div className="tux-home-layout">
            {!shopId ? (
              <EmptyState
                title="Restaurant unavailable"
                description="Your restaurant configuration is unavailable."
              />
            ) : !canReport ? (
              <EmptyState title="Home data is not available for this role" />
            ) : !data && query.isError ? (
              <ErrorState
                title="Home data is unavailable"
                description="No amounts or stock values can be confirmed."
                action={
                  <button
                    type="button"
                    className="admin-secondary-button"
                    onClick={() => void query.refetch()}
                  >
                    Retry
                  </button>
                }
              />
            ) : !data ? (
              <section
                className="tux-home-card tux-home-loading"
                aria-busy="true"
                aria-label="Loading Home"
              >
                <h2>
                  <ChartNoAxesColumn size={20} aria-hidden="true" />
                  Sales today
                </h2>
                <p role="status">Loading today's activity…</p>
                <div className="tux-home-facts" aria-hidden="true">
                  <div className="tux-home-skeleton" />
                  <div className="tux-home-skeleton" />
                  <div className="tux-home-skeleton" />
                </div>
              </section>
            ) : (
              <>
                <section className="tux-home-card tux-home-sales" aria-label="Sales today">
                  <div className="tux-home-heading">
                    <div>
                      <h2>
                        <ChartNoAxesColumn size={20} aria-hidden="true" />
                        {data.day && data.day.date !== data.today
                          ? 'Current business day'
                          : 'Sales today'}
                      </h2>
                      <p>{dateLabel(data.day?.date ?? data.today)}</p>
                    </div>
                    <span className="tux-home-day" data-state={data.day?.status ?? 'NONE'}>
                      {data.day?.status === 'OPEN'
                        ? 'Open'
                        : data.day?.status === 'CLOSED'
                          ? 'Closed'
                          : 'No day open'}
                    </span>
                  </div>
                  {!data.day ? <p className="tux-home-status">No business day open today</p> : null}
                  {query.isError ? (
                    <p className="tux-home-status" role="status">
                      Could not refresh. Showing last confirmed data.
                    </p>
                  ) : null}
                  <div className="tux-home-facts">
                    {canFinance ? (
                      <>
                        <Fact
                          label="Net sales"
                          value={amount(data.netSalesMinor)}
                          href={financeLink}
                          primary
                        />
                        <Fact
                          label="Paid orders"
                          value={count(data.paidOrderCount)}
                          href={financeLink}
                        />
                      </>
                    ) : null}
                    {canOrders ? (
                      <Fact
                        label="Active orders"
                        value={count(data.activeOrderCount)}
                        href="/orders?status=ACTIVE&period=all"
                      />
                    ) : null}
                  </div>
                </section>
                <section className="tux-home-card tux-home-attention" aria-label="Needs attention">
                  <div className="tux-home-heading">
                    <h2>
                      <TriangleAlert size={20} aria-hidden="true" />
                      Needs attention
                    </h2>
                    {actionable.length + Number(previousOpen) + Number(conflictCount > 0) > 0 ? (
                      <span className="tux-home-attention-count">
                        {actionable.length + Number(previousOpen) + Number(conflictCount > 0)}{' '}
                        {actionable.length + Number(previousOpen) + Number(conflictCount > 0) === 1
                          ? 'category'
                          : 'categories'}
                      </span>
                    ) : null}
                  </div>
                  {previousOpen ? (
                    <Link
                      className="tux-home-attention-row"
                      href={financeLink ?? '/finance/reconciliation'}
                    >
                      <span>Previous business day still open</span>
                      <strong data-tone="warning">{dateLabel(data.day!.date)}</strong>
                      <ChevronRight size={18} aria-hidden="true" />
                    </Link>
                  ) : null}
                  {conflictCount > 0 && (
                    <button
                      className="tux-home-attention-row tux-home-conflict-row"
                      type="button"
                      onClick={() => openPanel('conflicts')}
                    >
                      <span>Offline conflicts awaiting review</span>
                      <strong data-tone="critical">{count(conflictCount)}</strong>
                      <ChevronRight size={18} aria-hidden="true" />
                    </button>
                  )}
                  {actionable.map((a) => (
                    <AttentionRow key={a.label} {...a} />
                  ))}
                  {actionable.length === 0 &&
                  !unknown &&
                  !previousOpen &&
                  conflictCount === 0 &&
                  !conflictUnknown ? (
                    <p className="tux-home-status">
                      {alerts.length === 0
                        ? 'No alerts available for this role.'
                        : query.isError
                          ? 'Last confirmed: all clear'
                          : 'All clear'}
                    </p>
                  ) : null}
                  {unknown ? (
                    <p className="tux-home-status">Some alert counts are unavailable.</p>
                  ) : null}
                  {conflictUnknown && (
                    <p className="tux-home-status">
                      Offline conflict status unavailable. Refresh Home to check.
                    </p>
                  )}
                  {query.isError ? (
                    <p className="tux-home-status">Alert information may be out of date.</p>
                  ) : null}
                </section>
                {canFinance ? (
                  <section className="tux-home-card tux-home-payments" aria-label="Payments">
                    <h2>Payments</h2>
                    {data.paymentMethods === null ? (
                      <p className="tux-home-status">Payment breakdown unavailable.</p>
                    ) : data.paymentMethods.length === 0 ? (
                      <p className="tux-home-status">No payments for this day.</p>
                    ) : (
                      <div className="tux-home-payment-list">
                        {(allPayments ? data.paymentMethods : data.paymentMethods.slice(0, 2)).map(
                          (method) => (
                            <div key={method.id}>
                              {financeLink ? (
                                <Link
                                  href={`${financeLink}&paymentMethodId=${encodeURIComponent(method.id)}`}
                                  className="tux-home-payment-row"
                                >
                                  <span>{method.label}</span>
                                  <strong
                                    data-wide-money={
                                      formatEgp(method.netMinor).length > 18 ? 'true' : undefined
                                    }
                                  >
                                    {formatEgp(method.netMinor)}
                                  </strong>
                                  <ChevronRight size={16} aria-hidden="true" />
                                </Link>
                              ) : (
                                <div className="tux-home-payment-row">
                                  <span>{method.label}</span>
                                  <strong
                                    data-wide-money={
                                      formatEgp(method.netMinor).length > 18 ? 'true' : undefined
                                    }
                                  >
                                    {formatEgp(method.netMinor)}
                                  </strong>
                                </div>
                              )}
                            </div>
                          ),
                        )}
                        {data.paymentMethods.length > 2 ? (
                          <button
                            type="button"
                            className="admin-secondary-button tux-home-more-payments"
                            onClick={() => setAllPayments(!allPayments)}
                            aria-expanded={allPayments}
                          >
                            {allPayments
                              ? 'Show fewer methods'
                              : `Show ${data.paymentMethods.length - 2} more methods`}
                          </button>
                        ) : null}
                      </div>
                    )}
                  </section>
                ) : null}
              </>
            )}
            {(canRestaurant || canStaff) && shopId ? (
              <section className="tux-home-card tux-home-restaurant" aria-label="Restaurant">
                <div className="tux-home-heading">
                  <h2>
                    <Store size={20} aria-hidden="true" />
                    Restaurant
                  </h2>
                  {canRestaurant ? (
                    <button
                      type="button"
                      className="admin-secondary-button"
                      onClick={() => openPanel('restaurant')}
                    >
                      Manage restaurant
                    </button>
                  ) : null}
                </div>
                {canStaff ? (
                  <div className="tux-home-staff">
                    <h3>Staff on shift{data?.staff ? ` · ${data.staff.length}` : ''}</h3>
                    {!data || data.staff === null ? (
                      <p className="tux-home-status">
                        {query.isPending ? 'Loading staff…' : 'Staff status unavailable.'}
                      </p>
                    ) : data.staff.length === 0 ? (
                      <p className="tux-home-status">No staff clocked in</p>
                    ) : (
                      <Link href="/staff" className="tux-home-staff-link">
                        <ul>
                          {data.staff.map((worker) => (
                            <li key={worker.id}>
                              <span>{worker.name}</span>
                              <small>Since {timeLabel(worker.startedAt)}</small>
                            </li>
                          ))}
                        </ul>
                        <ChevronRight size={18} aria-hidden="true" />
                      </Link>
                    )}
                  </div>
                ) : null}
              </section>
            ) : null}
          </div>
        }
      />
      <ConfirmationDialog
        open={confirmTarget !== null}
        title="Discard unsaved changes?"
        description={
          conflictsOpen
            ? 'Your unsubmitted conflict review will be discarded.'
            : 'Your unsaved restaurant edits will be discarded.'
        }
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          setRestaurantDirty(false);
          setConflictDirty(false);
          if (confirmTarget) setPanel(confirmTarget);
          setConfirmTarget(null);
        }}
        onOpenChange={(open) => {
          if (!open) setConfirmTarget(null);
        }}
      />
    </PageScaffold>
  );
}
