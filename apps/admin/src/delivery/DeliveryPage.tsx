import './delivery.css';
import type {
  AdminDeliveryConfigMutationResult,
  AdminDeliveryWorkspace,
  RestaurantControlWorkspace,
  DeliveryZonePoint,
} from '@tux/admin-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { ChevronRight } from 'lucide-react';
import { useAdminSession } from '../auth/useAdminSession';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { ResponsiveMasterDetail } from '../components/layout/ResponsiveMasterDetail';
import { ConfirmationDialog } from '../components/overlay/AdminDialog';
import { adminFetch, AdminApiError } from '../lib/adminApi';
import { useShopScope, useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import { DeliveryBoundaryEditor } from './DeliveryBoundaryEditor';
import { ZoneEditor } from './ZoneEditor';
import {
  formatZoneFee,
  legacyDeliveryDestination,
  type DeliveryZoneDraft,
  type ZoneDeletion,
} from './deliveryZone';

export function DeliveryPage() {
  const { scope, principal } = useShopScope();
  const session = useAdminSession();
  const queryClient = useQueryClient();
  const [location, navigate] = useLocation();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const namespace = `${principal.businessId}:${principal.employeeId}`;
  const canManage = principal.role === 'OWNER' && principal.permissions.includes('delivery.manage');
  const restaurantQuery = useQuery({
    queryKey: ['admin', 'delivery-restaurant', namespace, shopId],
    enabled: Boolean(shopId && canManage && principal.permissions.includes('settings.manage')),
    queryFn: ({ signal }) =>
      adminFetch<RestaurantControlWorkspace>(
        `/api/admin/settings?shopId=${encodeURIComponent(shopId!)}&view=restaurant`,
        { signal },
      ),
  });
  const restaurant =
    restaurantQuery.data?.shop.id === shopId ? restaurantQuery.data?.shop : undefined;
  const reference =
    restaurant && restaurant.latitude !== null && restaurant.longitude !== null
      ? { latitude: restaurant.latitude, longitude: restaurant.longitude }
      : undefined;
  const [pin, setPin] = useState<DeliveryZonePoint | null>(null);
  const [address, setAddress] = useState('');
  const [locationBase, setLocationBase] = useState<RestaurantControlWorkspace | null>(null);
  const [locationError, setLocationError] = useState('');
  useEffect(() => {
    // Refetches may update canonical data, but cannot overwrite an unsaved location draft.
    if (!pin) setAddress(restaurant?.address ?? '');
  }, [restaurant?.address, pin]);
  useEffect(() => {
    setPin(null);
    setLocationBase(null);
    setLocationError('');
  }, [shopId]);

  function discardLocation() {
    setPin(null);
    setLocationBase(null);
    setAddress(restaurant?.address ?? '');
    setLocationError('');
  }

  function beginLocation(point: DeliveryZonePoint) {
    if (!restaurantQuery.data || restaurantQuery.data.shop.id !== shopId) return;
    if (!pin) setLocationBase(restaurantQuery.data);
    setPin(point);
    setLocationError('');
  }
  const locationMutation = useMutation({
    mutationFn: async () => {
      const current = locationBase;
      if (
        !current ||
        current.shop.id !== shopId ||
        !pin ||
        !address.trim() ||
        session.state.status !== 'authenticated'
      )
        throw new Error('Select a location and enter the address.');
      const s = current.shop;
      const result = await adminFetch<{ ok: boolean; code?: string }>(
        '/api/admin/settings',
        {
          method: 'POST',
          body: JSON.stringify({
            type: 'shop.identity.update',
            confirmLocation: true,
            publishRestaurant: true,
            shopId,
            name: s.name,
            contactPhone: s.contactPhone,
            address: address.trim(),
            latitude: pin.latitude,
            longitude: pin.longitude,
            expectedSettingsVersion: current.settingsVersion,
            expectedIdentity: {
              name: s.name,
              address: s.address,
              contactPhone: s.contactPhone,
              latitude: s.latitude,
              longitude: s.longitude,
            },
          }),
        },
        session.state.session.csrfToken,
      );
      if (!result.ok) throw new Error(result.code ?? 'Could not save restaurant location.');
    },
    onSuccess: async () => {
      setLocationError('');
      setPin(null);
      setLocationBase(null);
      await restaurantQuery.refetch();
      void queryClient.invalidateQueries({ queryKey: ['admin', 'restaurant-control'] });
    },
    onError: (err) =>
      setLocationError(
        err instanceof Error && err.message.includes('stale')
          ? 'Restaurant settings changed while editing. Cancel and select the location again to review the latest values.'
          : 'Could not save restaurant location. Your changes are still here.',
      ),
  });
  const [selectedId, setSelectedId] = useState<string | null | undefined>();
  const [dirty, setDirty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ZoneDeletion | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const destination = legacyDeliveryDestination(
      location,
      window.location.search,
      principal.permissions.includes('orders.view'),
    );
    if (destination) navigate(destination, { replace: true });
  }, [location, navigate, principal.permissions]);
  useEffect(() => {
    setSelectedId(undefined);
    setDirty(false);
    setConfirmDelete(null);
    setNotice('');
  }, [shopId]);
  const workspaceQuery = useQuery({
    queryKey: ['admin', 'delivery', shopId],
    enabled: Boolean(shopId),
    queryFn: () =>
      adminFetch<AdminDeliveryWorkspace>(
        `/api/admin/delivery?shopId=${encodeURIComponent(shopId!)}`,
      ),
  });
  type Command =
    | ({ type: 'delivery.zone.upsert' } & DeliveryZoneDraft)
    | { type: 'delivery.zone.delete'; zoneId: string; expectedVersion: number };
  const mutation = useMutation({
    mutationFn: async (input: Command) => {
      if (!shopId || session.state.status !== 'authenticated' || !canManage)
        throw new Error('session_required');
      const result = await adminFetch<AdminDeliveryConfigMutationResult>(
        '/api/admin/delivery',
        { method: 'POST', body: JSON.stringify({ shopId, ...input }) },
        session.state.session.csrfToken,
      );
      if (!result.ok) throw new AdminApiError(409, result.code);
      return result;
    },
    onSuccess: async (_result, command) => {
      setDirty(false);
      setConfirmDelete(null);
      setSelectedId(undefined);
      setNotice(
        command.type === 'delivery.zone.delete' ? 'Delivery zone deleted.' : 'Delivery zone saved.',
      );
      await queryClient.invalidateQueries({ queryKey: ['admin', 'delivery', shopId] });
    },
    onError: () => setConfirmDelete(null),
  });
  const pending = mutation.isPending;
  const locationPending = locationMutation.isPending;
  const hasDraft = dirty || pin !== null;
  const anyPending = pending || locationPending;
  useUnsavedShopDraft(hasDraft || anyPending);
  const selectedZone = workspaceQuery.data?.zones.find((zone) => zone.id === selectedId) ?? null;
  function select(id: string | null | undefined) {
    if (
      id === selectedId ||
      anyPending ||
      (hasDraft && !window.confirm('Discard unsaved changes?'))
    )
      return;
    setDirty(false);
    discardLocation();
    mutation.reset();
    setNotice('');
    setSelectedId(id);
  }
  useEffect(() => {
    if (!hasDraft && !anyPending) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const path = window.location.pathname + window.location.search + window.location.hash;
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest('a[href]');
      if (
        !link ||
        link.hasAttribute('download') ||
        link.getAttribute('target') ||
        link.closest('.admin-master-detail__back')
      )
        return;
      const url = new URL(link.getAttribute('href') ?? '', window.location.href);
      if (url.origin !== window.location.origin || url.pathname + url.search + url.hash === path)
        return;
      if (anyPending || !window.confirm('Discard unsaved changes?')) {
        event.preventDefault();
        event.stopPropagation();
      } else {
        setDirty(false);
        setPin(null);
        setLocationBase(null);
        setLocationError('');
      }
    };
    const onPop = (event: PopStateEvent) => {
      if (window.location.pathname + window.location.search + window.location.hash === path) return;
      if (anyPending || !window.confirm('Discard unsaved changes?')) {
        event.stopImmediatePropagation();
        window.history.pushState(window.history.state, '', path);
      } else {
        setDirty(false);
        setPin(null);
        setLocationBase(null);
        setLocationError('');
      }
    };
    window.addEventListener('beforeunload', guard);
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPop, true);
    return () => {
      window.removeEventListener('beforeunload', guard);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPop, true);
    };
  }, [hasDraft, anyPending]);
  const error = mutation.isError
    ? 'The delivery zone could not be saved or deleted. Refresh to check for recent changes and try again.'
    : null;
  const workspace = workspaceQuery.data;
  return (
    <PageScaffold
      title="Delivery"
      description="Manage delivery areas and fees."
      className="delivery-zones-page"
      primaryAction={
        shopId && workspace && !workspaceQuery.isError && canManage && selectedId !== null ? (
          <button
            type="button"
            className="admin-primary-button"
            onClick={() => select(null)}
            disabled={anyPending}
          >
            Add zone
          </button>
        ) : undefined
      }
    >
      {!shopId ? <EmptyState title="Restaurant unavailable" /> : null}
      {workspaceQuery.isLoading ? <LoadingState title="Loading delivery zones" /> : null}
      {workspaceQuery.isError && !workspace ? (
        <ErrorState
          title="Delivery zones unavailable"
          description="The latest delivery zones could not be loaded."
          action={
            <button
              type="button"
              className="admin-secondary-button"
              onClick={() => void workspaceQuery.refetch()}
            >
              Try again
            </button>
          }
        />
      ) : null}
      {notice ? (
        <p className="delivery-zone-notice" role="status">
          {notice}
        </p>
      ) : null}
      {workspaceQuery.isError && workspace ? (
        <p className="admin-inline-error" role="alert">
          Could not refresh delivery zones. Existing information and unsaved changes are preserved.{' '}
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => void workspaceQuery.refetch()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {workspace && restaurant && selectedId === undefined ? (
        <section className="delivery-location-overview">
          <h2>Restaurant location and delivery areas</h2>
          <p>{restaurant.address || 'Restaurant location not set'}</p>
          <DeliveryBoundaryEditor
            key={
              restaurant.id +
              String(locationBase ? locationBase.shop.latitude : restaurant.latitude) +
              String(locationBase ? locationBase.shop.longitude : restaurant.longitude)
            }
            value={null}
            onChange={() => {}}
            disabled={locationPending}
            overview
            restaurant={pin ?? reference}
            zones={workspace.zones}
            onUseCenter={beginLocation}
          />
          {pin && (
            <div>
              <label>
                Restaurant address{' '}
                <input
                  aria-label="Restaurant address"
                  value={address}
                  disabled={locationPending}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </label>
              <p>
                Latitude {pin.latitude.toFixed(6)}, longitude {pin.longitude.toFixed(6)}
              </p>
              <button
                type="button"
                disabled={locationMutation.isPending || !address.trim()}
                onClick={() => locationMutation.mutate()}
              >
                Confirm restaurant location
              </button>
              <button type="button" disabled={locationPending} onClick={discardLocation}>
                Cancel location edit
              </button>
            </div>
          )}
          {locationError && <p role="alert">{locationError}</p>}
        </section>
      ) : null}
      {workspace ? (
        <ResponsiveMasterDetail
          className="delivery-zones-master"
          listLabel="Delivery zones"
          detailLabel="Delivery zone"
          backHref="/delivery"
          detailActive={selectedId !== undefined && canManage}
          activeTabId={selectedId ?? (selectedId === null ? 'new' : null)}
          onClosePanel={() => select(undefined)}
          list={
            workspace.zones.length === 0 ? (
              <EmptyState
                title="No delivery zones yet"
                description="Add an area and set its delivery fee."
              />
            ) : (
              <div className="tux-delivery-zone-list">
                <div className="delivery-zone-list-header" aria-hidden="true">
                  <span>Zone</span>
                  <span>Delivery fee</span>
                  <span>Status</span>
                  <span />
                </div>
                {workspace.zones.map((zone) => {
                  const content = (
                    <>
                      <strong>
                        {zone.name}
                        <small className="delivery-zone-coverage-label">
                          {zone.customFeeAllowed
                            ? 'Custom · Operations only'
                            : zone.boundary
                              ? 'Mapped area'
                              : 'Manual · Operations only'}
                        </small>
                      </strong>
                      <span className="delivery-zone-fee">
                        {zone.customFeeAllowed ? 'Up to ' : ''}
                        {formatZoneFee(zone.feeMinor)} EGP
                      </span>
                      <span className="delivery-zone-status" data-active={zone.active}>
                        {zone.active ? 'Available' : 'Unavailable'}
                      </span>
                      <span className="delivery-zone-chevron">
                        {canManage ? <ChevronRight size={18} aria-hidden="true" /> : null}
                      </span>
                    </>
                  );
                  return canManage ? (
                    <button
                      className="tux-delivery-zone-row"
                      key={zone.id}
                      type="button"
                      aria-current={selectedId === zone.id ? 'true' : undefined}
                      disabled={anyPending}
                      onClick={() => select(zone.id)}
                    >
                      {content}
                    </button>
                  ) : (
                    <article className="tux-delivery-zone-row" key={zone.id}>
                      {content}
                    </article>
                  );
                })}
              </div>
            )
          }
          detail={
            selectedId !== undefined && canManage ? (
              selectedId === null || selectedZone ? (
                <ZoneEditor
                  key={selectedId ?? 'new'}
                  zone={selectedZone}
                  zones={workspace.zones}
                  restaurant={reference}
                  pending={pending}
                  error={error}
                  onDirty={setDirty}
                  onSave={(input) => mutation.mutate({ type: 'delivery.zone.upsert', ...input })}
                  onCancel={() => select(undefined)}
                  onDelete={setConfirmDelete}
                />
              ) : (
                <EmptyState
                  title="Zone not available"
                  description="This zone is no longer available."
                />
              )
            ) : undefined
          }
        />
      ) : null}
      <ConfirmationDialog
        open={confirmDelete !== null}
        title="Delete delivery zone?"
        description={`${confirmDelete?.name ?? 'This zone'} will no longer be offered for delivery. Existing order history is preserved.`}
        confirmLabel="Delete zone"
        destructive
        pending={pending}
        onOpenChange={(open) => {
          if (!pending && !open) setConfirmDelete(null);
        }}
        onConfirm={() => {
          if (confirmDelete)
            mutation.mutate({
              type: 'delivery.zone.delete',
              zoneId: confirmDelete.zoneId,
              expectedVersion: confirmDelete.expectedVersion,
            });
        }}
      />
    </PageScaffold>
  );
}
