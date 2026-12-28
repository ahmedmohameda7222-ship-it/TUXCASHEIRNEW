import type {
  CustomerDirectoryEntry,
  CustomerDirectoryResult,
  CustomerSort,
  CustomerProfile,
  AdminCustomerMergeResult,
} from '@tux/admin-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useLocation } from 'wouter';
import { useAdminSession } from '../auth/useAdminSession';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { useRecordPanelTabs } from '../components/layout/recordPanelTabs';
import { detailIdFromPath, detailPath } from '../components/layout/detailRoute';
import { adminFetch } from '../lib/adminApi';
import { createRetainedCommandIds } from '../lib/retainedCommandIds';
import { useShopScope, useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import { CustomerDirectory } from './CustomerDirectory';
import { CustomerDetailPage } from './CustomerDetailPage';
import { CustomerMergeDialog } from './CustomerMergeDialog';
import { OnlineAccounts } from './OnlineAccounts';
import './customers.css';

function useDebouncedQuery(value: string) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), 250);
    return () => clearTimeout(timer);
  }, [value]);
  return debounced;
}
export function CustomersPage() {
  const { scope, principal } = useShopScope();
  const session = useAdminSession(),
    client = useQueryClient();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const [location, navigate] = useLocation();
  const selectedId =
    location === '/customers/settings' ? null : detailIdFromPath(location, '/customers');
  useEffect(() => {
    if (location === '/customers/settings') navigate('/customers', { replace: true });
  }, [location, navigate]);
  const [onlineAccounts, setOnlineAccounts] = useState(false);
  const [sort, setSort] = useState<CustomerSort>('name');
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState(''),
    [mergeOpen, setMergeOpen] = useState(false),
    [mergeSearch, setMergeSearch] = useState('');
  useUnsavedShopDraft(mergeOpen);
  const search = useDebouncedQuery(query),
    mergeQuery = useDebouncedQuery(mergeSearch);
  useEffect(() => {
    setQuery('');
    setPage(0);
    setSort('name');
    setMergeOpen(false);
    setMergeSearch('');
  }, [shopId]);
  const namespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const commandIds = useMemo(() => createRetainedCommandIds(namespace), [namespace]);
  const directory = (term: string, sortValue: CustomerSort, offset: number, limit: number) =>
    adminFetch<CustomerDirectoryResult>(
      `/api/admin/customers?shopId=${encodeURIComponent(shopId!)}&view=directory&q=${encodeURIComponent(term)}&sort=${sortValue}&offset=${offset}&limit=${limit}`,
    );
  const list = useQuery({
    queryKey: ['admin', 'customers', shopId, 'directory', search, sort, page],
    enabled: Boolean(shopId),
    queryFn: () => directory(search, sort, page * 10, 10),
  });
  const profile = useQuery({
    queryKey: ['admin', 'customers', shopId, 'profile', selectedId],
    enabled: Boolean(shopId && selectedId),
    queryFn: () =>
      adminFetch<{ customer: CustomerProfile }>(
        `/api/admin/customers?shopId=${encodeURIComponent(shopId!)}&view=profile&customerId=${encodeURIComponent(selectedId!)}`,
      ).then((r) => r.customer),
  });
  const canMerge = principal.permissions.includes('customers.merge');
  const candidates = useQuery({
    queryKey: ['admin', 'customers', shopId, 'merge-candidates', mergeQuery],
    enabled: Boolean(shopId && selectedId && canMerge && mergeOpen),
    queryFn: () => directory(mergeQuery, 'name', 0, 50),
  });
  const merge = useMutation({
    mutationFn: async (candidate: CustomerDirectoryEntry) => {
      if (!selectedId || session.state.status !== 'authenticated')
        throw new Error('customer_required');
      const intent = {
        survivorCustomerId: selectedId,
        mergedCustomerId: candidate.id,
        confirmed: true,
      };
      const commandId = commandIds.forIntent('customer.merge', intent);
      const result = await adminFetch<AdminCustomerMergeResult>(
        '/api/admin/customers',
        { method: 'POST', body: JSON.stringify({ type: 'customer.merge', ...intent, commandId }) },
        session.state.session.csrfToken,
      );
      if (!result.ok) throw new Error(result.code);
      commandIds.complete('customer.merge', intent);
      return result;
    },
    onSuccess: async () => {
      setPage(0);
      setMergeOpen(false);
      setMergeSearch('');
      await client.invalidateQueries({ queryKey: ['admin', 'customers', shopId] });
      toast.success('Customer profiles merged');
    },
    onError: () => toast.error('Customer merge failed'),
  });
  const customers = list.data?.customers ?? [],
    detail = profile.data?.id === selectedId ? profile.data : undefined;
  const selected = detail ?? customers.find((customer) => customer.id === selectedId);
  const panel = useRecordPanelTabs(
    shopId,
    selectedId,
    selected ? selected.displayName?.trim() || 'Unnamed customer' : null,
    (id) => navigate(id ? detailPath('/customers', id) : '/customers', { replace: !id }),
  );
  if (!shopId) return <PageScaffold title="Customers" description="Restaurant unavailable." />;
  return (
    <PageScaffold title="Customers">
      {principal.role === 'OWNER' ? (
        <div className="admin-online-accounts__tabs" aria-label="Customer directories">
          <button
            className="admin-secondary-button"
            aria-pressed={!onlineAccounts}
            onClick={() => setOnlineAccounts(false)}
          >
            Customers
          </button>
          <button
            className="admin-secondary-button"
            aria-pressed={onlineAccounts}
            onClick={() => setOnlineAccounts(true)}
          >
            Online Accounts
          </button>
        </div>
      ) : null}
      {onlineAccounts && principal.role === 'OWNER' ? (
        <OnlineAccounts key={shopId} shopId={shopId} />
      ) : (
        <ResponsiveMasterDetail
          {...panel}
          className="admin-customers-master-detail"
          listLabel="Customers"
          detailLabel="Customer detail"
          detailActive={selectedId !== null}
          backHref="/customers"
          list={
            <CustomerDirectory
              key={shopId}
              result={list.data}
              sort={sort}
              page={page}
              onSortChange={setSort}
              onPageChange={setPage}
              selectedId={selectedId}
              query={query}
              onQueryChange={setQuery}
              onSelect={(id) => navigate(detailPath('/customers', id))}
              loading={list.isLoading}
              fetching={list.isFetching || query !== search}
              error={list.isError}
              onRetry={() => void list.refetch()}
            />
          }
          detail={
            profile.isLoading ? (
              <LoadingState title="Loading customer" />
            ) : profile.isError ? (
              <ErrorState
                title="Customer unavailable"
                action={
                  <button className="admin-secondary-button" onClick={() => void profile.refetch()}>
                    Retry
                  </button>
                }
              />
            ) : detail ? (
              <CustomerDetailPage
                key={detail.id}
                customer={detail}
                canMerge={canMerge}
                canViewOrders={principal.permissions.includes('orders.view')}
                onMerge={() => {
                  setMergeSearch('');
                  setMergeOpen(true);
                }}
              />
            ) : (
              <EmptyState title="Customer unavailable" />
            )
          }
        />
      )}
      {!onlineAccounts && detail && canMerge ? (
        <CustomerMergeDialog
          key={`${shopId}:${detail.id}`}
          open={mergeOpen}
          survivor={detail}
          candidates={(candidates.data?.customers ?? []).filter((c) => c.id !== selectedId)}
          search={mergeSearch}
          loading={candidates.isLoading || candidates.isFetching || mergeQuery !== mergeSearch}
          error={candidates.isError || merge.isError}
          pending={merge.isPending}
          onSearchChange={setMergeSearch}
          onClose={() => {
            setMergeOpen(false);
            setMergeSearch('');
          }}
          onConfirm={(candidate) => merge.mutate(candidate)}
        />
      ) : null}
    </PageScaffold>
  );
}
