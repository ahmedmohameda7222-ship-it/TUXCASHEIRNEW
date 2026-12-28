import { publishCanonicalChange } from './canonicalRefresh';
import {
  parseEntityId,
  type BusinessDayId,
  type Instant,
  type OrderId,
  type ShopId,
} from '@tux/domain';
import type { OperationsDatabase } from '@tux/persistence';
import {
  AutomaticOutboxScheduler,
  createOperationsRevisionProbe,
  readOperationsRevisions,
  startPrivateRealtimeHints,
  readOperationsRealtimeLease,
  readDueOutboxWorkKey,
  HttpInventoryFeedTransport,
  HttpOrderLifecycleFeedTransport,
  HttpOutboxTransport,
  InventoryConvergenceService,
  OrderLifecycleConvergenceService,
  OrderLifecycleConflictError,
  OutboxSyncService,
} from '@tux/sync';
import { browserSyncStatusStore } from './syncStatus';
import { recoverMissingBusinessDayStart } from './businessDayStartRecovery';

const INVENTORY_SYNC_INTERVAL_MS = 15_000;
const MISSING_BUSINESS_DAY_DIAGNOSTIC =
  /Business Day ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) has not materialized\./i;

export interface BrowserRewardClaimReconciler {
  reconcileClaims(
    shopId: ShopId,
    hasCommittedCheckoutIntent: (
      checkoutIntentId: string,
      reservationId: string,
    ) => Promise<boolean>,
  ): Promise<void>;
}

export interface BrowserAutomaticSyncHandle {
  stop(): void;
}

declare const __TUX_OPERATIONS_REALTIME_ORIGIN__: string;

export function startBrowserAutomaticSync(input: {
  readonly database: OperationsDatabase;
  readonly now: () => Instant;
  readonly shopId?: ShopId;
  readonly rewardClaims?: BrowserRewardClaimReconciler;
  readonly refreshConfiguration?: () => Promise<void>;
}): BrowserAutomaticSyncHandle {
  const endpoint = new URL('/api/operations-sync', window.location.origin).toString();
  const service = new OutboxSyncService(
    input.database,
    new HttpOutboxTransport({
      endpoint,
      onDependencyMissing: async (event, missingDayId) => {
        const businessDayId = parseEntityId<BusinessDayId>(missingDayId);
        await recoverMissingBusinessDayStart({
          database: input.database,
          businessDayId,
          shopId: event.shopId,
          createUuid: () => crypto.randomUUID(),
        });
      },
      onOrderDependencyMissing: async (_event, missingOrderId) => {
        const orderId = parseEntityId<OrderId>(missingOrderId);
        await input.database.transaction((transaction) =>
          transaction.outbox.recoverMissingOrderPlacement(orderId),
        );
      },
    }),
    { now: input.now },
    input.shopId,
  );
  let lifecycleIssue: OrderLifecycleConflictError | null = null;
  let stopped = false;
  const scheduler = new AutomaticOutboxScheduler(service, {
    readDueLocalWorkKey: () => readDueOutboxWorkKey(input.database, input.now(), input.shopId),
    onStart: () => {
      if (!stopped) browserSyncStatusStore.markSyncStarted();
    },
    onResult: (result) => {
      if (!stopped) browserSyncStatusStore.markSyncFinished(lifecycleIssue ?? result);
    },
  });

  const recoverPreviousMissingBusinessDay = async (): Promise<void> => {
    if (input.shopId === undefined) return;
    const deliveryStatus = await input.database.transaction((transaction) =>
      transaction.outbox.getDeliveryStatus(input.shopId),
    );
    const missingDayId = deliveryStatus.lastError?.match(MISSING_BUSINESS_DAY_DIAGNOSTIC)?.[1];
    if (missingDayId === undefined) return;
    await recoverMissingBusinessDayStart({
      database: input.database,
      businessDayId: parseEntityId<BusinessDayId>(missingDayId),
      shopId: input.shopId,
      createUuid: () => crypto.randomUUID(),
    });
    if (!stopped) scheduler.trigger();
  };

  let convergenceTimer: number | null = null;
  let inventoryRunning = false;
  let lifecycleRunning = false;
  let rewardClaimsRunning = false;
  const synchronizeRewardClaims = async (): Promise<void> => {
    if (
      stopped ||
      input.shopId === undefined ||
      input.rewardClaims === undefined ||
      rewardClaimsRunning
    ) {
      return;
    }
    rewardClaimsRunning = true;
    try {
      await input.rewardClaims.reconcileClaims(
        input.shopId,
        async (checkoutIntentId, reservationId) => {
          const order = await input.database.transaction((transaction) =>
            transaction.orders.getByIdempotencyKey(input.shopId!, checkoutIntentId),
          );
          return order?.rewardReservationId === reservationId;
        },
      );
    } catch {
      // Canonical claims remain protected until a later startup/reconnect reconciliation succeeds.
    } finally {
      rewardClaimsRunning = false;
    }
  };
  const synchronizeInventory = async (): Promise<void> => {
    if (stopped || input.shopId === undefined || inventoryRunning) return;
    inventoryRunning = true;
    try {
      const inventoryEndpoint = new URL(
        '/api/operations-inventory',
        window.location.origin,
      ).toString();
      const convergence = new InventoryConvergenceService(
        input.database,
        new HttpInventoryFeedTransport({ endpoint: inventoryEndpoint }),
      );
      await convergence.syncShop(input.shopId);
      if (!stopped) publishCanonicalChange({ shopId: input.shopId, kind: 'INVENTORY' });
    } catch {
      // Operations remains usable from its last known-good local inventory projection.
      if (input.refreshConfiguration) throw new Error('Inventory refresh unavailable.');
    } finally {
      inventoryRunning = false;
    }
  };

  const synchronizeLifecycle = async (): Promise<void> => {
    if (stopped || input.shopId === undefined || lifecycleRunning) return;
    lifecycleRunning = true;
    try {
      const lifecycleEndpoint = new URL(
        '/api/operations-order-lifecycle',
        window.location.origin,
      ).toString();
      const convergence = new OrderLifecycleConvergenceService(
        input.database,
        new HttpOrderLifecycleFeedTransport({ endpoint: lifecycleEndpoint }),
      );
      const applied = await convergence.syncShop(input.shopId);
      if (!stopped && applied > 0) publishCanonicalChange({ shopId: input.shopId, kind: 'ORDERS' });
      lifecycleIssue = null;
    } catch (cause) {
      if (cause instanceof OrderLifecycleConflictError && !stopped) {
        lifecycleIssue = cause;
        browserSyncStatusStore.markSyncFinished(cause);
      }
      // Operations remains usable from its last known-good local lifecycle projection.
      if (input.refreshConfiguration) throw cause;
    } finally {
      lifecycleRunning = false;
    }
  };

  const scopedProbe =
    input.shopId && input.refreshConfiguration
      ? createOperationsRevisionProbe({
          read: () => readOperationsRevisions(endpoint, input.shopId!),
          isVisible: () => !stopped && document.visibilityState === 'visible' && navigator.onLine,
          refresh: async (scopes) => {
            if (stopped) return;
            const shopId = input.shopId!;
            const jobs: Promise<void>[] = [];
            if (scopes.includes('configuration') || scopes.includes('staff'))
              jobs.push(input.refreshConfiguration!());
            if (scopes.includes('inventory') || scopes.includes('purchasing'))
              jobs.push(synchronizeInventory());
            if (scopes.includes('orders'))
              jobs.push(
                synchronizeLifecycle().then(() => {
                  if (!stopped) publishCanonicalChange({ shopId, kind: 'ONLINE_ORDERS' });
                }),
              );
            if (scopes.includes('whatsapp')) publishCanonicalChange({ shopId, kind: 'WHATSAPP' });
            if (scopes.includes('purchasing'))
              publishCanonicalChange({ shopId, kind: 'PURCHASING' });
            const outcomes = await Promise.allSettled(jobs);
            if (outcomes.some((result) => result.status === 'rejected'))
              throw new Error('Scoped refresh incomplete.');
          },
        })
      : null;
  const realtimeOrigin =
    typeof __TUX_OPERATIONS_REALTIME_ORIGIN__ === 'string'
      ? __TUX_OPERATIONS_REALTIME_ORIGIN__
      : '';
  const hints =
    scopedProbe && input.shopId && realtimeOrigin
      ? startPrivateRealtimeHints({
          shopId: input.shopId,
          namespace: 'operations',
          expectedOrigin: realtimeOrigin,
          available: () => !stopped && document.visibilityState === 'visible' && navigator.onLine,
          readLease: (signal) => readOperationsRealtimeLease(endpoint, signal),
          onHint: () => void scopedProbe.wake(),
          onReconnect: () => void scopedProbe.wake(),
        })
      : null;
  const refreshVisible = () => {
    if (!stopped) {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        hints?.wake();
        void scopedProbe?.tick(true);
      } else hints?.pause();
    }
  };
  browserSyncStatusStore.markRemoteConfigured();
  if (input.shopId !== undefined) {
    void synchronizeRewardClaims();
    if (scopedProbe) {
      void scopedProbe.tick();
      convergenceTimer = window.setInterval(() => {
        void scopedProbe.tick();
      }, 5000);
      window.addEventListener('focus', refreshVisible);
      document.addEventListener('visibilitychange', refreshVisible);
    } else {
      void synchronizeInventory();
      void synchronizeLifecycle();
      if (typeof window.setInterval === 'function') {
        convergenceTimer = window.setInterval(() => {
          void synchronizeRewardClaims();
          void synchronizeInventory();
          void synchronizeLifecycle();
        }, INVENTORY_SYNC_INTERVAL_MS);
      }
    }
  }
  // Existing reward-authority retry is independent of the revision feed.
  const rewardTimer = scopedProbe
    ? window.setInterval(() => void synchronizeRewardClaims(), INVENTORY_SYNC_INTERVAL_MS)
    : null;

  const onOnline = (): void => {
    if (stopped) return;
    browserSyncStatusStore.setOnline(true);
    scheduler.trigger();
    void synchronizeRewardClaims();
    if (scopedProbe) refreshVisible();
    else {
      void synchronizeInventory();
      void synchronizeLifecycle();
    }
  };
  const onOffline = (): void => {
    if (!stopped) {
      hints?.pause();
      browserSyncStatusStore.setOnline(false);
    }
  };

  const registeredNetworkListeners =
    typeof window.addEventListener === 'function' && typeof navigator !== 'undefined';
  if (registeredNetworkListeners) {
    browserSyncStatusStore.setOnline(navigator.onLine);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
  }

  scheduler.start();
  void recoverPreviousMissingBusinessDay().catch(() => {
    // The ordinary delivery callback retries the exact recovery when the dependency responds 425.
  });
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      scheduler.stop();
      hints?.stop();
      if (scopedProbe) {
        scopedProbe.stop();
        window.removeEventListener('focus', refreshVisible);
        document.removeEventListener('visibilitychange', refreshVisible);
      }
      if (rewardTimer !== null) window.clearInterval(rewardTimer);
      if (convergenceTimer !== null) {
        window.clearInterval(convergenceTimer);
        convergenceTimer = null;
      }
      if (registeredNetworkListeners) {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      }
    },
  };
}
