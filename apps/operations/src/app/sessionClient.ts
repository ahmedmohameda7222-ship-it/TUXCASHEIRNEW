import {
  ApplicationCommandCoordinator,
  CoordinatedOperationsSessionService,
  OperationsBulkStockService,
  OperationsPurchasesService,
  OperationsConfigurationSyncService,
  OperationsEndDayService,
  OperationsExpensesService,
  OperationsOnlineOrderAcceptanceService,
  OperationsOrdersBoardService,
  OperationsOrdersService,
  OperationsWhatsAppService,
  OperationsWorkerAuthenticationService,
  WorkerMenuLayoutRetryController,
  WorkerMenuLayoutService,
  WorkerUiPreferencesRetryController,
  WorkerUiPreferencesService,
  err,
  ok,
  readPreviousDeliveryContact,
  workerMenuLayoutUpdateFromFlatProductOrder,
  assertSafeOfflineDay,
  CanonicalTransportUnavailableError,
  CanonicalConfigurationPendingError,
  cacheVerifiedPurchaseProjection,
  reconcileCanonicalDayRecovery,
  type OperationsSessionResult,
  type WorkerCredentialStore,
  type WorkerMenuLayoutSyncIdentity,
  type WorkerUiPreferencesSyncIdentity,
} from '@tux/application';
import {
  flattenWorkerMenuLayoutProductOrder,
  instant,
  parseEntityId,
  parseWorkerUiPreferences,
  type BusinessDayId,
  type ShopId,
  type WorkerMenuLayout,
  type WorkerUiPreferences,
} from '@tux/domain';
import type { OperationsDatabase, WorkerUiPreferencesRepository } from '@tux/persistence';
import { HttpOutboxTransport, OutboxSyncService } from '@tux/sync';
import {
  IndexedDbBulkStockStore,
  IndexedDbExpenseLedgerStore,
  IndexedDbOperationsDatabase,
  IndexedDbOperatorSessionReadModel,
  IndexedDbOrderDraftStore,
  IndexedDbWhatsAppStore,
  IndexedDbWorkerMenuLayoutStore,
} from '@tux/persistence/browser';
import type {
  TuxBulkStockApi,
  TuxPurchasesApi,
  TuxEndDayApi,
  TuxExpensesApi,
  TuxOrdersApi,
  TuxOrdersBoardApi,
  TuxWhatsAppApi,
  TuxWorkerMenuLayoutApi,
  TuxWorkerUiPreferencesApi,
} from '@tux/platform-contracts';
import { startBrowserAutomaticSync } from './automaticSync';
import { browserSyncStatusStore } from './syncStatus';
import { recoverMissingBusinessDayStart } from './businessDayStartRecovery';
import {
  DeviceSessionScopeChangedError,
  VercelBrowserRemoteGateway,
  WorkerSessionLeaseLostError,
} from './browserRemote';
import { activateBrowserRestaurant } from './browserShopScope';
import { fenceStaleBrowserSession } from './browserSessionScope';
import { BrowserOrderPrinter } from './browserOrderPrinter';
import { BrowserOrderRewardAuthority } from './browserOrderRewards';
import { VercelBrowserWhatsAppRemote } from './browserWhatsAppRemote';
import { BrowserPbkdf2PinVerifier } from './browserPinVerifier';

export interface OperationsSessionClient {
  getState(): Promise<OperationsSessionResult>;
  submitPin(pin: string): Promise<OperationsSessionResult>;
  signOut(): Promise<OperationsSessionResult>;
  shouldCloseDayOnSignOut?(): Promise<boolean>;
}

export type OperationsWorkerMenuLayoutClient = TuxWorkerMenuLayoutApi;
export type OperationsWorkerUiPreferencesClient = TuxWorkerUiPreferencesApi;
export type OperationsOrdersClient = TuxOrdersApi;
export type OperationsOrdersBoardClient = TuxOrdersBoardApi;
export type OperationsExpensesClient = TuxExpensesApi;
export type OperationsBulkStockClient = TuxBulkStockApi;
export type OperationsPurchasesClient = TuxPurchasesApi;
export type OperationsEndDayClient = TuxEndDayApi;
export type OperationsWhatsAppClient = TuxWhatsAppApi;

export async function closeBrowserDayAndFlush(input: {
  readonly shopId: ShopId;
  readonly input: Parameters<TuxEndDayApi['closeDay']>[0];
  readonly closeDay: TuxEndDayApi['closeDay'];
  readonly flushShopOutbox: (shopId: ShopId) => Promise<void>;
  readonly getSyncIssue?: () => Promise<string | null>;
  readonly getPendingCount?: () => Promise<number>;
}): ReturnType<TuxEndDayApi['closeDay']> {
  const result = await input.closeDay(input.input);
  if (!result.ok) return result;
  try {
    await input.flushShopOutbox(input.shopId);
    const issue = await input.getSyncIssue?.();
    if (
      issue?.includes('End Day purchase totals changed') ||
      issue?.includes('End Day financial snapshot changed')
    )
      return { ok: true, value: { ...result.value, syncIssue: issue } };
  } catch {
    // The local close and immutable outbox remain authoritative for the next reconnect.
  }
  if (input.getPendingCount) {
    try {
      if ((await input.getPendingCount()) === 0) return result;
    } catch {
      /* cannot claim remote closure without confirmed status */
    }
    return { ok: true, value: { ...result.value, syncPending: true } };
  }
  return result;
}

export async function deliverWorkerSessionOriginBeforeHeartbeat(input: {
  readonly flushShopOutbox: () => Promise<unknown>;
  readonly hasPendingSessionOrigin: () => Promise<boolean>;
  readonly touchWorkerSession: () => Promise<unknown>;
}): Promise<void> {
  await input.flushShopOutbox();
  if (await input.hasPendingSessionOrigin()) return;
  await input.touchWorkerSession();
}

interface BrowserRuntime {
  readonly database: OperationsDatabase;
  readonly session: CoordinatedOperationsSessionService;
  readonly workerMenuLayout: TuxWorkerMenuLayoutApi;
  readonly workerUiPreferences: TuxWorkerUiPreferencesApi;
  readonly orders: OperationsOrdersService;
  findPreviousDeliveryContact: OperationsOrdersClient['findCustomerByPhone'];
  readonly ordersBoard: OperationsOrdersBoardService;
  readonly expenses: OperationsExpensesService;
  readonly bulkStock: OperationsBulkStockService;
  readonly purchases: OperationsPurchasesService;
  readonly endDay: OperationsEndDayService;
  closeDay(input: Parameters<TuxEndDayApi['closeDay']>[0]): ReturnType<TuxEndDayApi['closeDay']>;
  getState(): Promise<OperationsSessionResult>;
  submitPin(pin: string): Promise<OperationsSessionResult>;
  signOut(): Promise<OperationsSessionResult>;
  shouldCloseDayOnSignOut(): Promise<boolean>;
}

// Only the intentionally named E2E fixture build running on loopback can
// exercise legacy IndexedDB worker credentials without the server BFF.
// Production, staging and authenticated PIN E2E retain the full
// server-verified cookie + worker authentication boundary.
const LEGACY_BROWSER_E2E =
  import.meta.env.MODE === 'e2e-browser-fallback' &&
  typeof window !== 'undefined' &&
  (window.location.hostname === '127.0.0.1' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname.endsWith('.localhost'));

let browserRuntimePromise: Promise<BrowserRuntime> | null = null;
let browserWhatsAppPromise: Promise<OperationsWhatsAppService> | null = null;

async function browserWhatsAppRuntime(): Promise<OperationsWhatsAppService> {
  if (browserWhatsAppPromise === null) {
    browserWhatsAppPromise = (async () => {
      const store = new IndexedDbWhatsAppStore('tux-operations-v2');
      await store.initialize();
      const database: OperationsDatabase = {
        transaction: async (work) => (await browserRuntime()).database.transaction(work),
      };
      return new OperationsWhatsAppService(
        new VercelBrowserWhatsAppRemote(),
        store,
        { getState: async () => (await browserRuntime()).getState() },
        () => instant(new Date()),
        database,
      );
    })();
  }
  return browserWhatsAppPromise;
}

async function browserRuntime(): Promise<BrowserRuntime> {
  if (browserRuntimePromise === null) {
    browserRuntimePromise = (async () => {
      const database = new IndexedDbOperationsDatabase();
      await database.initialize();
      const menuLayoutStore = new IndexedDbWorkerMenuLayoutStore();
      await menuLayoutStore.initialize();
      const readModel = new IndexedDbOperatorSessionReadModel();
      await readModel.initialize();
      const draftStore = new IndexedDbOrderDraftStore();
      await draftStore.initialize();
      const expenseStore = new IndexedDbExpenseLedgerStore();
      await expenseStore.initialize();
      const bulkStockStore = new IndexedDbBulkStockStore();
      await bulkStockStore.initialize();
      // Shared IndexedDB state is local to this browser origin, not to one tab.
      // Serialize local commands across tabs to fence draft writes against End Day.
      const coordinator = new ApplicationCommandCoordinator(
        navigator.locks
          ? (work) =>
              navigator.locks.request('tux-operations-local-command', { mode: 'exclusive' }, () =>
                work(),
              )
          : undefined,
      );
      const runtime = {
        now: () => instant(new Date()),
        createUuid: () => crypto.randomUUID(),
      };
      const rewardAuthority = new BrowserOrderRewardAuthority();

      const remoteGateway = new VercelBrowserRemoteGateway();
      const configurationService = new OperationsConfigurationSyncService(
        database,
        coordinator,
        remoteGateway,
      );
      const preferencesRepository: WorkerUiPreferencesRepository = {
        get: (shopId, workerId) =>
          database.transaction((transaction) =>
            transaction.workerUiPreferences.get(shopId, workerId),
          ),
        put: (preferences) =>
          database.transaction((transaction) => transaction.workerUiPreferences.put(preferences)),
        delete: (shopId, workerId) =>
          database.transaction((transaction) =>
            transaction.workerUiPreferences.delete(shopId, workerId),
          ),
      };
      const preferencesService = new WorkerUiPreferencesService(
        preferencesRepository,
        remoteGateway,
        runtime.now,
      );
      const menuLayoutService = new WorkerMenuLayoutService(
        menuLayoutStore,
        remoteGateway,
        { getWorkerMenuLayoutCatalog: (shopId) => menuLayoutStore.getCatalog(shopId) },
        runtime.now,
      );

      let activePreferenceIdentity: WorkerUiPreferencesSyncIdentity | null = null;
      let activeMenuLayoutIdentity: WorkerMenuLayoutSyncIdentity | null = null;
      const preferencesRetry = new WorkerUiPreferencesRetryController(
        preferencesService,
        () => activePreferenceIdentity,
      );
      const menuLayoutRetry = new WorkerMenuLayoutRetryController(
        menuLayoutService,
        () => activeMenuLayoutIdentity,
      );
      let activeSyncShopId: ShopId | null = null;
      let automaticSyncHandle: ReturnType<typeof startBrowserAutomaticSync> | null = null;
      let sessionLeaseTimer: number | null = null;
      let sessionLeaseHeartbeat: (() => Promise<void>) | null = null;
      let preferenceRetryStarted = false;
      let menuLayoutRetryStarted = false;
      let flushShopOutbox: (shopId: ShopId) => Promise<void> = async () => undefined;

      const retryPreferences = (): void => {
        void preferencesRetry.syncActive();
      };

      // The reserved .localhost fixture exercises the actual preference
      // subscription without enabling outbox, inventory or shop configuration
      // polling. Production and the authenticated Branch + PIN E2E never enter
      // this branch.
      const startLegacyRemotePreferenceFixture = (): void => {
        if (!LEGACY_BROWSER_E2E || !window.location.hostname.endsWith('.localhost')) return;
        if (!preferenceRetryStarted) {
          preferencesRetry.start();
          preferenceRetryStarted = true;
          window.addEventListener('online', retryPreferences);
        }
        retryPreferences();
      };
      const retryMenuLayout = (): void => {
        void menuLayoutRetry.syncActive();
      };
      const retryWorkerState = (): void => {
        retryPreferences();
        retryMenuLayout();
      };

      const stopRemoteRuntime = (): void => {
        automaticSyncHandle?.stop();
        automaticSyncHandle = null;
        if (sessionLeaseTimer !== null) {
          window.clearInterval(sessionLeaseTimer);
          sessionLeaseTimer = null;
        }
        window.removeEventListener('focus', refreshSessionLease);
        window.removeEventListener('online', refreshSessionLease);
        document.removeEventListener('visibilitychange', refreshVisibleSessionLease);
        sessionLeaseHeartbeat = null;
        activeSyncShopId = null;
      };

      const refreshSessionLease = (): void => {
        void sessionLeaseHeartbeat?.();
      };

      const refreshVisibleSessionLease = (): void => {
        if (document.visibilityState === 'visible') refreshSessionLease();
      };

      const refreshShopMenu = async (shopId: ShopId): Promise<void> => {
        const refreshed = await configurationService.sync(shopId);
        if (
          (refreshed.status === 'APPLIED' ||
            (refreshed.status === 'UP_TO_DATE' && refreshed.version !== null)) &&
          activeSyncShopId === shopId
        ) {
          window.dispatchEvent(
            new CustomEvent('tux:operations-menu-ready', {
              detail: { shopId, version: refreshed.version },
            }),
          );
        }
        if (
          refreshed.status === 'INVALID_REMOTE_CONFIGURATION' ||
          refreshed.status === 'LOCAL_PERSISTENCE_ERROR'
        ) {
          console.warn('[Operations] Menu data refresh failed:', refreshed.status);
        }
        if (refreshed.status !== 'APPLIED' && refreshed.status !== 'UP_TO_DATE')
          throw new Error('Configuration refresh unavailable.');
      };

      const startRemoteRuntime = (shopId: ShopId): void => {
        // An upgraded browser may have a stale historical shop. Never leave the previous shop's
        // outbox, inventory or configuration polls active under Shop B's cookie.
        if (activeSyncShopId !== shopId) {
          stopRemoteRuntime();
          activeSyncShopId = shopId;
          automaticSyncHandle = startBrowserAutomaticSync({
            database,
            now: runtime.now,
            shopId,
            rewardClaims: rewardAuthority,
            refreshConfiguration: () => refreshShopMenu(shopId),
          });
          const heartbeat = async (): Promise<void> => {
            try {
              const day = await database.transaction((tx) =>
                tx.businessDays.getOpenForShop(shopId),
              );
              if (day?.status !== 'OPEN') return;
              const workerSession = await readModel.getOpenWorkerSession(day.id);
              if (workerSession === null) return;
              await deliverWorkerSessionOriginBeforeHeartbeat({
                flushShopOutbox: () => flushShopOutbox(shopId),
                hasPendingSessionOrigin: async () => {
                  const pending = await database.transaction((tx) =>
                    tx.outbox.listPending(instant('9999-12-31T23:59:59Z'), 100000, shopId),
                  );
                  return pending.some(
                    (event) =>
                      event.businessDayId === day.id &&
                      (event.eventType === 'BUSINESS_DAY_STARTED' ||
                        ((event.eventType === 'WORKER_SIGNED_IN' ||
                          event.eventType === 'WORKER_SWITCHED') &&
                          event.aggregateId === workerSession.id)),
                  );
                },
                touchWorkerSession: () =>
                  remoteGateway.touchWorkerSession(day.id, workerSession.id),
              });
            } catch (cause) {
              if (cause instanceof WorkerSessionLeaseLostError) {
                // Canonical authority has explicitly ended this session. Fence
                // the local client immediately so it cannot resume split-brain.
                const finishTransition = remoteGateway.beginDeviceSessionTransition();
                try {
                  await session.signOut();
                } finally {
                  finishTransition();
                }
                stopRemoteRuntime();
                activePreferenceIdentity = null;
                activeMenuLayoutIdentity = null;
              }
              // Transient network/server failures keep local state durable; a
              // later heartbeat or event delivery retries them.
            }
          };
          sessionLeaseHeartbeat = heartbeat;
          void heartbeat();
          sessionLeaseTimer = window.setInterval(() => void heartbeat(), 60 * 1000);
          window.addEventListener('focus', refreshSessionLease);
          window.addEventListener('online', refreshSessionLease);
          document.addEventListener('visibilitychange', refreshVisibleSessionLease);
        }
        if (!preferenceRetryStarted) {
          preferencesRetry.start();
          preferenceRetryStarted = true;
        }
        if (!menuLayoutRetryStarted) {
          menuLayoutRetry.start();
          menuLayoutRetryStarted = true;
        }
        if (preferenceRetryStarted && menuLayoutRetryStarted) {
          window.removeEventListener('online', retryWorkerState);
          window.addEventListener('online', retryWorkerState);
        }
      };

      let refreshPurchaseCache: ((result: OperationsSessionResult) => Promise<void>) | null = null;
      const trackWorkerIdentity = (result: OperationsSessionResult): void => {
        if (!result.ok || result.value.status !== 'ACTIVE') {
          activePreferenceIdentity = null;
          activeMenuLayoutIdentity = null;
          return;
        }
        const identity = {
          shopId: result.value.shopId,
          workerId: result.value.operator.id,
        };
        activePreferenceIdentity = identity;
        activeMenuLayoutIdentity = identity;
        if (preferenceRetryStarted) retryPreferences();
        if (menuLayoutRetryStarted) retryMenuLayout();
        void refreshPurchaseCache?.(result);
      };

      const pinVerifier = new BrowserPbkdf2PinVerifier();
      const session = new CoordinatedOperationsSessionService(
        database,
        readModel,
        pinVerifier,
        runtime,
        coordinator,
        // Browser credentials and restaurant identity are authenticated by the
        // remote bootstrap authority. Catalog hydration is NOT a login gate.
        { requireActivatedConfiguration: false },
      );
      // The public getState() performs the remote fence before starting runtime
      // for an ACTIVE local session. Do not query the same cookie or start sync
      // here before that fence. Signed-out installations still recover their
      // existing browser device identity before PIN enrollment (e.g. cleared IDB).
      const startupState = await session.getState();
      if (!startupState.ok || startupState.value.status !== 'ACTIVE') {
        try {
          await remoteGateway.currentSession();
        } catch {
          // Offline installations retain the stable local device identity.
        }
      }
      const workerCredentialStore: WorkerCredentialStore = {
        put: (worker) => database.transaction((transaction) => transaction.workers.put(worker)),
        fenceMatchingPin: async (pin) => {
          const state = await session.getState();
          if (!state.ok || state.value.status === 'CONFIGURATION_REQUIRED') return;
          const workers = await readModel.listActiveWorkers(state.value.shopId);
          const matches: Array<(typeof workers)[number]> = [];
          for (const worker of workers) {
            if (await pinVerifier.verify(pin, worker.pinHash)) matches.push(worker);
          }
          if (matches.length === 0) return;
          await database.transaction(async (transaction) => {
            for (const worker of matches) {
              await transaction.workers.put({ ...worker, active: false });
            }
          });
        },
      };

      const activeIdentityFromSession = async (): Promise<WorkerMenuLayoutSyncIdentity> => {
        const result = await session.getState();
        if (!result.ok || result.value.status !== 'ACTIVE') {
          throw new Error('Active worker session required.');
        }
        return {
          shopId: result.value.shopId,
          workerId: result.value.operator.id,
        };
      };

      const compatiblePreferences = async (
        identity: WorkerMenuLayoutSyncIdentity,
        menuLayout?: WorkerMenuLayout | null,
        legacyPreferences?: WorkerUiPreferences | null,
      ): Promise<WorkerUiPreferences | null> => {
        const legacy =
          legacyPreferences === undefined
            ? await preferencesRepository.get(identity.shopId, identity.workerId)
            : legacyPreferences;
        const layout =
          menuLayout === undefined
            ? await menuLayoutStore.get(identity.shopId, identity.workerId)
            : menuLayout;
        if (legacy === null && layout === null) return null;
        return parseWorkerUiPreferences({
          shopId: identity.shopId,
          workerId: identity.workerId,
          categoryOrder: layout?.categoryOrder ?? legacy?.categoryOrder ?? [],
          categoryAlignment: layout?.categoryAlignment ?? legacy?.categoryAlignment ?? 'left',
          productOrder:
            layout === null || layout === undefined
              ? (legacy?.productOrder ?? [])
              : flattenWorkerMenuLayoutProductOrder(layout),
          accentColor: legacy?.accentColor ?? null,
          updatedAt: layout?.updatedAt ?? legacy?.updatedAt ?? runtime.now(),
          serverVersion: legacy?.serverVersion ?? 0,
          syncState: layout?.syncState ?? legacy?.syncState ?? 'CLEAN',
        });
      };

      const workerMenuLayout: TuxWorkerMenuLayoutApi = {
        load: async () => {
          const identity = await activeIdentityFromSession();
          return menuLayoutService.load(identity.shopId, identity.workerId);
        },
        subscribe: (listener) => menuLayoutService.subscribe(listener),
        updateMenuLayout: async (input) => {
          const identity = await activeIdentityFromSession();
          return menuLayoutService.updateMenuLayout(identity.shopId, identity.workerId, input);
        },
        resetMenuLayout: async () => {
          const identity = await activeIdentityFromSession();
          await menuLayoutService.resetMenuLayout(identity.shopId, identity.workerId);
        },
      };

      const workerUiPreferences: TuxWorkerUiPreferencesApi = {
        load: async () => {
          const identity = await activeIdentityFromSession();
          const layout = await menuLayoutService
            .load(identity.shopId, identity.workerId)
            .catch(() => menuLayoutStore.get(identity.shopId, identity.workerId));
          return compatiblePreferences(identity, layout);
        },
        subscribe: (listener) => {
          let active = true;
          const publishCurrent = async (): Promise<void> => {
            try {
              const identity = await activeIdentityFromSession();
              const preferences = await compatiblePreferences(identity);
              if (active && preferences !== null) listener(preferences);
            } catch {
              // Worker/session transitions intentionally fence stale preference notifications.
            }
          };
          const unsubscribePreferences = preferencesService.subscribe(() => void publishCurrent());
          const unsubscribeLayout = menuLayoutService.subscribe(() => void publishCurrent());
          return () => {
            active = false;
            unsubscribePreferences();
            unsubscribeLayout();
          };
        },
        updateMenuLayout: async (input) => {
          const identity = await activeIdentityFromSession();
          const isReset =
            input.categoryOrder.length === 0 &&
            input.productOrder.length === 0 &&
            input.categoryAlignment === 'left';
          const layout = isReset
            ? await menuLayoutService.resetMenuLayout(identity.shopId, identity.workerId)
            : await menuLayoutService.updateMenuLayout(
                identity.shopId,
                identity.workerId,
                workerMenuLayoutUpdateFromFlatProductOrder({
                  categoryOrder: input.categoryOrder,
                  categoryAlignment: input.categoryAlignment,
                  productOrder: input.productOrder,
                  catalog: await menuLayoutStore.getCatalog(identity.shopId),
                }),
              );
          return (await compatiblePreferences(identity, layout))!;
        },
        updateAccentColor: async (accentColor) => {
          const identity = await activeIdentityFromSession();
          const updated = await preferencesService.updateAccentColor(
            identity.shopId,
            identity.workerId,
            accentColor,
          );
          if (preferenceRetryStarted) retryPreferences();
          return (await compatiblePreferences(identity, undefined, updated))!;
        },
        resetMenuLayout: async () => {
          const identity = await activeIdentityFromSession();
          await menuLayoutService.resetMenuLayout(identity.shopId, identity.workerId);
        },
      };

      flushShopOutbox = async (shopId: ShopId): Promise<void> => {
        const endpoint = new URL('/api/operations-sync', window.location.origin).toString();
        const service = new OutboxSyncService(
          database,
          new HttpOutboxTransport({
            endpoint,
            onDependencyMissing: async (event, missingDayId) => {
              await recoverMissingBusinessDayStart({
                database,
                businessDayId: parseEntityId<BusinessDayId>(missingDayId),
                shopId: event.shopId,
                createUuid: runtime.createUuid,
              });
            },
            onOrderDependencyMissing: async (_event, missingOrderId) => {
              await database.transaction((transaction) =>
                transaction.outbox.recoverMissingOrderPlacement(parseEntityId(missingOrderId)),
              );
            },
          }),
          { now: runtime.now },
          shopId,
        );
        for (let batch = 0; batch < 4; batch += 1) {
          const result = await service.syncOnce(50);
          if (result.failed > 0 || result.delivered < 50) break;
        }
      };

      const reconcileOnlineDay = async (shopId: ShopId) =>
        reconcileCanonicalDayRecovery({
          database,
          shopId,
          requireOpeningAuthority: true,
          drainLocalOutbox: () => flushShopOutbox(shopId),
          readCanonicalState: (localDayId) =>
            remoteGateway.readCanonicalOpenBusinessDay(shopId, localDayId),
        });
      const checkDayBeforeLogin = async (shopId: ShopId): Promise<boolean> => {
        try {
          return (await reconcileOnlineDay(shopId)).existingDay;
        } catch (cause) {
          if (
            cause instanceof CanonicalConfigurationPendingError &&
            cause.minimumVersion !== undefined
          ) {
            try {
              await refreshShopMenu(shopId);
            } catch {
              throw cause;
            }
            return (await reconcileOnlineDay(shopId)).existingDay;
          }
          if (cause instanceof CanonicalTransportUnavailableError) {
            await assertSafeOfflineDay(database, shopId);
            return true;
          }
          throw cause;
        }
      };
      const verifyEndDayAuthority = async (shopId: ShopId): Promise<'ONLINE' | 'OFFLINE'> => {
        try {
          if (!navigator.onLine) throw new CanonicalTransportUnavailableError('Offline');
          if (!(await reconcileOnlineDay(shopId)).existingDay)
            throw new Error('The active Business Day is not canonical.');
          return 'ONLINE';
        } catch (cause) {
          if (cause instanceof CanonicalTransportUnavailableError) {
            await assertSafeOfflineDay(database, shopId);
            return 'OFFLINE';
          }
          throw cause;
        }
      };

      const bootstrapWithPin = async (pin: string): Promise<OperationsSessionResult> => {
        try {
          const bootstrap = await remoteGateway.bootstrap(pin);
          if (activeSyncShopId !== bootstrap.shopId) stopRemoteRuntime();
          await activateBrowserRestaurant(database, readModel, bootstrap.shop, bootstrap.worker);
          const existingDay = await checkDayBeforeLogin(bootstrap.shopId);
          const signedIn = await session.submitAuthenticatedWorker(pin, bootstrap.worker);
          if (signedIn.ok && signedIn.value.status === 'ACTIVE' && !existingDay)
            await checkDayBeforeLogin(bootstrap.shopId);
          // The remote cookie and the local PIN result must both be valid before
          // background sync is permitted to run under this shop.
          if (signedIn.ok && signedIn.value.status === 'ACTIVE') {
            startRemoteRuntime(signedIn.value.shopId);
          }
          return signedIn.ok && signedIn.value.status === 'ACTIVE' && existingDay
            ? { ok: true, value: { ...signedIn.value, existingDay: true } }
            : signedIn;
        } catch (cause) {
          return err({
            code: 'REMOTE_SYNC_ERROR',
            message:
              cause instanceof Error ? cause.message : 'Could not sign in to TUX Operations.',
            cause,
          });
        }
      };

      const submitPin = async (pin: string): Promise<OperationsSessionResult> => {
        if (LEGACY_BROWSER_E2E) {
          const result = await session.submitPin(pin);
          trackWorkerIdentity(result);
          if (result.ok && result.value.status === 'ACTIVE') {
            startLegacyRemotePreferenceFixture();
          }
          return result;
        }
        const state = await session.getState();
        if (!state.ok) {
          trackWorkerIdentity(state);
          return state;
        }
        if (state.value.status === 'CONFIGURATION_REQUIRED') {
          const result = await bootstrapWithPin(pin);
          trackWorkerIdentity(result);
          return result;
        }

        const shopId = state.value.shopId;
        let existingDay = false;
        let deviceSessionMissing = false;
        const workerAuthentication = new OperationsWorkerAuthenticationService(
          session,
          {
            authenticate: async () => {
              const verified = await remoteGateway.authenticateWorker(pin);
              deviceSessionMissing = verified.status === 'DEVICE_SESSION_MISSING';
              if (verified.status === 'AUTHENTICATED' || verified.status === 'UNAVAILABLE') {
                try {
                  if (verified.status === 'AUTHENTICATED')
                    existingDay = await checkDayBeforeLogin(verified.worker.shopId);
                  else {
                    await assertSafeOfflineDay(database, shopId);
                    existingDay = true;
                  }
                } catch (cause) {
                  return {
                    status: 'SERVER_ERROR',
                    message:
                      cause instanceof Error
                        ? cause.message
                        : 'Canonical Business Day lookup failed.',
                  };
                }
              }
              return verified;
            },
          },
          workerCredentialStore,
        );
        const authenticated = await workerAuthentication.submitPin(pin);
        // Missing cookie is distinct from an explicitly rejected device. Only the former
        // may restore a browser session by verifying the real PIN with bootstrap authority.
        const result = deviceSessionMissing ? await bootstrapWithPin(pin) : authenticated;
        if (
          result.ok &&
          result.value.status === 'ACTIVE' &&
          !existingDay &&
          !deviceSessionMissing
        ) {
          try {
            await checkDayBeforeLogin(result.value.shopId);
          } catch (cause) {
            return err({
              code: 'REMOTE_SYNC_ERROR',
              message: cause instanceof Error ? cause.message : 'Business Day recovery required.',
            });
          }
        }
        if (result.ok && result.value.status === 'ACTIVE') startRemoteRuntime(result.value.shopId);
        trackWorkerIdentity(result);
        return result.ok && result.value.status === 'ACTIVE' && existingDay
          ? { ok: true, value: { ...result.value, existingDay: true } }
          : result;
      };

      const retryPendingClose = () => {
        void getState();
      };
      const getState = async (): Promise<OperationsSessionResult> => {
        if (LEGACY_BROWSER_E2E) {
          const result = await session.getState();
          trackWorkerIdentity(result);
          return result;
        }
        const generation = remoteGateway.deviceVerificationGeneration;
        const localState = await session.getState();
        const active =
          localState.ok && localState.value.status === 'ACTIVE' ? localState.value : null;
        // If the local worker row cannot be read, do not share authority. The
        // existing session and remote checks still run independently.
        const workerSession =
          active === null
            ? null
            : await readModel.getOpenWorkerSession(active.businessDayId).catch(() => null);
        const scope =
          active !== null && workerSession?.workerId === active.operator.id
            ? JSON.stringify([
                active.shopId,
                active.businessDayId,
                active.operator.id,
                workerSession.id,
              ])
            : undefined;
        const scopeChanged = () => generation !== remoteGateway.deviceVerificationGeneration;
        const staleResult = (): OperationsSessionResult =>
          err({
            code: 'REMOTE_SYNC_ERROR',
            message: 'Worker session changed during verification. Try again.',
          });
        if (scopeChanged()) return staleResult();
        let deviceScopeChanged = false;
        let fencedGeneration: number | null = null;
        const result = await fenceStaleBrowserSession(
          localState,
          async () => {
            try {
              return (await remoteGateway.currentSession(scope))?.shopId ?? null;
            } catch (cause) {
              // A newer identity is not a network outage and must never
              // authorize an old scoped background read as offline.
              if (cause instanceof DeviceSessionScopeChangedError) deviceScopeChanged = true;
              throw cause;
            }
          },
          async () => {
            if (scopeChanged()) return staleResult();
            // A definitive missing/different cookie still closes the local session.
            const finish = remoteGateway.beginDeviceSessionTransition();
            try {
              const closed = await session.signOut();
              return closed;
            } finally {
              finish();
              // Own transition increments once at begin and once at finish.
              // An unrelated interleaved login/logout must not be adopted.
              fencedGeneration = generation + 2;
            }
          },
        );
        if (deviceScopeChanged || (fencedGeneration === null && scopeChanged()))
          return staleResult();
        if (fencedGeneration !== null) {
          if (fencedGeneration !== remoteGateway.deviceVerificationGeneration) return staleResult();
          stopRemoteRuntime();
          trackWorkerIdentity(result);
          return result;
        }
        if (result.ok && result.value.status === 'ACTIVE') {
          const shopId = result.value.shopId;
          try {
            if (navigator.onLine) await checkDayBeforeLogin(shopId);
            else await assertSafeOfflineDay(database, result.value.shopId);
          } catch (cause) {
            if (scopeChanged()) return staleResult();
            // Foreground canonical recovery can drain the outbox before the
            // automatic scheduler reports a rejected event. Stop the retired
            // scheduler first, then publish the persisted issue, never a stale
            // "Synced" indicator while unresolved order evidence is quarantined.
            stopRemoteRuntime();
            try {
              const status = await database.transaction((tx) =>
                tx.outbox.getDeliveryStatus(shopId),
              );
              if (status.quarantinedCount > 0 || status.lastError !== null) {
                browserSyncStatusStore.markSyncFinished({
                  attempted: 0,
                  delivered: 0,
                  failed: status.pendingCount > 0 ? 1 : 0,
                  quarantined: 0,
                  dependencyBlocked: 0,
                  blockedUntil: null,
                  lastError: status.lastError,
                  pendingCount: status.pendingCount,
                  quarantinedCount: status.quarantinedCount,
                  nextRetryAt: status.nextAttemptAt,
                  lastSuccessfulDeliveryAt: status.lastSuccessfulDeliveryAt,
                });
              } else {
                browserSyncStatusStore.markSyncFinished(
                  cause instanceof Error ? cause : new Error('Business Day recovery required.'),
                );
              }
            } catch {
              browserSyncStatusStore.markSyncFinished(new Error('Business Day recovery required.'));
            }
            return err({
              code: 'REMOTE_SYNC_ERROR',
              message: cause instanceof Error ? cause.message : 'Business Day recovery required.',
            });
          }
          if (scopeChanged()) return staleResult();
          startRemoteRuntime(result.value.shopId);
        } else if (localState.ok && localState.value.status === 'ACTIVE') {
          // A stale/revoked active session was fenced, not a local End Day close.
          stopRemoteRuntime();
        } else if (result.ok && result.value.status !== 'CONFIGURATION_REQUIRED') {
          const scope = result.value.shopId;
          const pending = await database.transaction((tx) => tx.outbox.getDeliveryStatus(scope));
          if (scopeChanged()) return staleResult();
          if (pending.pendingCount > 0 && activeSyncShopId === scope) {
            // Device authority was established before local close; retain its scoped scheduler.
          } else if (pending.pendingCount > 0) {
            try {
              const verified = await remoteGateway.currentSession();
              if (scopeChanged()) return staleResult();
              if (verified?.shopId === scope) startRemoteRuntime(scope);
              else stopRemoteRuntime();
            } catch (cause) {
              if (scopeChanged() || cause instanceof DeviceSessionScopeChangedError)
                return staleResult();
              stopRemoteRuntime();
              window.addEventListener('online', retryPendingClose, { once: true });
            }
          } else stopRemoteRuntime();
        } else stopRemoteRuntime();
        if (scopeChanged()) return staleResult();
        trackWorkerIdentity(result);
        return result;
      };

      const shouldCloseDayOnSignOut = async (): Promise<boolean> => {
        if (LEGACY_BROWSER_E2E) return true;
        const state = await session.getState();
        if (!state.ok || state.value.status !== 'ACTIVE') return true;
        const workerSession = await readModel.getOpenWorkerSession(state.value.businessDayId);
        if (workerSession === null) return true;
        const decision = await remoteGateway.prepareWorkerExit(
          state.value.businessDayId,
          workerSession.id,
        );
        return decision === 'END_DAY_REQUIRED';
      };

      const signOut = async (): Promise<OperationsSessionResult> => {
        const before = await session.getState();
        const result = await session.signOut();
        if (!LEGACY_BROWSER_E2E && result.ok && before.ok && before.value.status === 'ACTIVE') {
          try {
            // A second browser should see this departure before it decides
            // whether its operator is the final worker. Offline failures keep
            // the immutable sign-out event in the local outbox.
            await flushShopOutbox(before.value.shopId);
          } catch {
            // The original local mutation remains durable for next login.
          }
        }
        stopRemoteRuntime();
        trackWorkerIdentity(result);
        return result;
      };

      if (preferenceRetryStarted || menuLayoutRetryStarted) {
        trackWorkerIdentity(await session.getState());
      }

      const purchases = new OperationsPurchasesService(
        async () => {
          const state = await session.getState();
          if (!state.ok || state.value.status !== 'ACTIVE')
            throw new Error('Sign in before recording purchases.');
          const businessDayId = state.value.businessDayId;
          const marker = await database.transaction((tx) =>
            tx.businessDays.getCanonicalVerification(businessDayId),
          );
          if (marker === 'CONFLICT' || marker?.startsWith('RECOVERY_ONLY'))
            throw new Error(
              'Business Day recovery required; reconcile and close before recording purchases.',
            );
          const workerSession = await readModel.getOpenWorkerSession(state.value.businessDayId);
          if (!workerSession || workerSession.workerId !== state.value.operator.id)
            throw new Error('Worker session is unavailable.');
          await flushShopOutbox(state.value.shopId);
          return {
            shopId: state.value.shopId,
            sessionId: workerSession.id,
            workerId: workerSession.workerId,
            businessDayId: state.value.businessDayId,
          };
        },
        async (method, query, body) => {
          const response = await fetch(`/api/operations-purchases${query ? `?${query}` : ''}`, {
            method,
            credentials: 'same-origin',
            cache: 'no-store',
            headers: {
              accept: 'application/json',
              ...(body ? { 'content-type': 'application/json' } : {}),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(10000),
          });
          if (response.status >= 500)
            throw new Error('Purchase service did not confirm the response.');
          return response.json();
        },
      );
      refreshPurchaseCache = async (result) => {
        if (LEGACY_BROWSER_E2E || !result.ok || result.value.status !== 'ACTIVE') return;
        try {
          const state = result.value;
          const marker = await database.transaction((tx) =>
            tx.businessDays.getCanonicalVerification(state.businessDayId),
          );
          if (!marker || !/^(RECOVERY_ONLY:)?[a-f0-9]{64}$/i.test(marker)) return;
          await flushShopOutbox(state.shopId);
          const workerSession = await readModel.getOpenWorkerSession(state.businessDayId);
          if (!workerSession || workerSession.workerId !== state.operator.id) return;
          const projection = await purchases.paymentProjection({
            shopId: state.shopId,
            businessDayId: state.businessDayId,
            workerId: state.operator.id,
            sessionId: workerSession.id,
          });
          await cacheVerifiedPurchaseProjection(database, state.businessDayId, projection);
        } catch {
          /* no purchase-payment baseline is fabricated */
        }
      };
      const endDay = new OperationsEndDayService(
        database,
        readModel,
        draftStore,
        expenseStore,
        runtime,
        coordinator,
        LEGACY_BROWSER_E2E ? undefined : (identity) => purchases.paymentProjection(identity),
        LEGACY_BROWSER_E2E ? undefined : verifyEndDayAuthority,
      );
      const closeDay: BrowserRuntime['closeDay'] = async (input) => {
        if (!navigator.locks && !LEGACY_BROWSER_E2E)
          return err({
            code: 'CONFLICT_ERROR',
            message:
              'This browser cannot safely coordinate local order drafts. Close the Business Day from the Windows Operations app.',
          });
        const before = await session.getState();
        if (!before.ok || before.value.status !== 'ACTIVE') return endDay.closeDay(input);
        const shopId = before.value.shopId;
        return closeBrowserDayAndFlush({
          shopId,
          input,
          closeDay: (closeInput) => endDay.closeDay(closeInput),
          flushShopOutbox,
          getSyncIssue: async () =>
            (await database.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).lastError,
          getPendingCount: async () =>
            (await database.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).pendingCount,
        });
      };

      const withDeviceSessionTransition = async <T>(work: () => Promise<T>): Promise<T> => {
        const finish = remoteGateway.beginDeviceSessionTransition();
        try {
          return await work();
        } finally {
          finish();
        }
      };

      return {
        database,
        session,
        workerMenuLayout,
        workerUiPreferences,
        orders: new OperationsOrdersService(
          database,
          readModel,
          draftStore,
          runtime,
          coordinator,
          new BrowserOrderPrinter(),
          rewardAuthority,
        ),
        findPreviousDeliveryContact: async (shopId, phone) => {
          const state = await session.getState();
          if (
            !state.ok ||
            state.value.status !== 'ACTIVE' ||
            state.value.shopId !== shopId ||
            state.value.recoveryOnly
          )
            return ok(null);
          const workerSession = await readModel.getOpenWorkerSession(state.value.businessDayId);
          if (!workerSession || workerSession.workerId !== state.value.operator.id) return ok(null);
          try {
            // No phone number in a URL/log. The BFF and trusted SQL resolve the enrolled device and current worker independently.
            const response = await fetch('/api/operations-inventory?route=customer-contact', {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({
                shopId,
                workerSessionId: workerSession.id,
                workerId: workerSession.workerId,
                businessDayId: state.value.businessDayId,
                phone,
              }),
              signal: AbortSignal.timeout(5000),
            });
            return ok(await readPreviousDeliveryContact(response, shopId, phone));
          } catch {
            return ok(null);
          }
        },
        ordersBoard: new OperationsOrdersBoardService(database, readModel, runtime, coordinator),
        expenses: new OperationsExpensesService(
          database,
          readModel,
          expenseStore,
          runtime,
          coordinator,
        ),
        bulkStock: new OperationsBulkStockService(
          database,
          readModel,
          bulkStockStore,
          runtime,
          coordinator,
        ),
        purchases,
        endDay,
        closeDay: (input) => withDeviceSessionTransition(() => closeDay(input)),
        getState,
        submitPin: (pin) => withDeviceSessionTransition(() => submitPin(pin)),
        signOut: () => withDeviceSessionTransition(signOut),
        shouldCloseDayOnSignOut,
      };
    })();
  }
  return browserRuntimePromise;
}

export function createOperationsWhatsAppClient(): OperationsWhatsAppClient {
  const desktop = window.tuxDesktop?.whatsapp;
  if (desktop !== undefined) return desktop;
  return {
    loadInbox: async (cursor) => (await browserWhatsAppRuntime()).loadInbox(cursor),
    loadConversation: async (conversationId) =>
      (await browserWhatsAppRuntime()).loadConversation(conversationId),
    resolveMessagingTarget: async (input) =>
      (await browserWhatsAppRuntime()).resolveMessagingTarget(input),
    sendTemplate: async (input) => (await browserWhatsAppRuntime()).sendTemplate(input),
    sendText: async (input) => (await browserWhatsAppRuntime()).sendText(input),
    sendMedia: async (input) => (await browserWhatsAppRuntime()).sendMedia(input),
    sendLocation: async (input) => (await browserWhatsAppRuntime()).sendLocation(input),
    retryFailedMessage: async (input) => (await browserWhatsAppRuntime()).retryFailedMessage(input),
    getMediaAccess: async (messageId) => (await browserWhatsAppRuntime()).getMediaAccess(messageId),
    markRead: async (conversationId, readVersion) =>
      (await browserWhatsAppRuntime()).markRead(conversationId, readVersion),
    markUnread: async (conversationId) =>
      (await browserWhatsAppRuntime()).markUnread(conversationId),
    archive: async (conversationId, archived) =>
      (await browserWhatsAppRuntime()).archive(conversationId, archived),
    setFollowUp: async (conversationId, followUp) =>
      (await browserWhatsAppRuntime()).setFollowUp(conversationId, followUp),
    linkOrder: async (input) => (await browserWhatsAppRuntime()).linkOrder(input),
    saveDraft: async (conversationId, text) =>
      (await browserWhatsAppRuntime()).saveDraft(conversationId, text),
    getDraft: async (conversationId) => (await browserWhatsAppRuntime()).getDraft(conversationId),
    resolveCustomerOrderContext: async (conversationId) =>
      (await browserWhatsAppRuntime()).resolveCustomerOrderContext(conversationId),
  };
}

export function createOperationsSessionClient(): OperationsSessionClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.session;
  return {
    getState: async () => (await browserRuntime()).getState(),
    submitPin: async (pin: string) => (await browserRuntime()).submitPin(pin),
    signOut: async () => (await browserRuntime()).signOut(),
    shouldCloseDayOnSignOut: async () => (await browserRuntime()).shouldCloseDayOnSignOut(),
  };
}

export function createWorkerMenuLayoutClient(): OperationsWorkerMenuLayoutClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.workerMenuLayout;
  return {
    load: async () => (await browserRuntime()).workerMenuLayout.load(),
    subscribe: (listener) => {
      let active = true;
      let unsubscribe = (): void => undefined;
      void browserRuntime().then((runtime) => {
        if (!active) return;
        unsubscribe = runtime.workerMenuLayout.subscribe(listener);
      });
      return () => {
        active = false;
        unsubscribe();
      };
    },
    updateMenuLayout: async (input) =>
      (await browserRuntime()).workerMenuLayout.updateMenuLayout(input),
    resetMenuLayout: async () => (await browserRuntime()).workerMenuLayout.resetMenuLayout(),
  };
}

export function createWorkerUiPreferencesClient(): OperationsWorkerUiPreferencesClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.workerUiPreferences;
  return {
    load: async () => (await browserRuntime()).workerUiPreferences.load(),
    subscribe: (listener) => {
      let active = true;
      let unsubscribe = (): void => undefined;
      void browserRuntime().then((runtime) => {
        if (!active) return;
        unsubscribe = runtime.workerUiPreferences.subscribe(listener);
      });
      return () => {
        active = false;
        unsubscribe();
      };
    },
    updateMenuLayout: async (input) =>
      (await browserRuntime()).workerUiPreferences.updateMenuLayout(input),
    updateAccentColor: async (accentColor) =>
      (await browserRuntime()).workerUiPreferences.updateAccentColor(accentColor),
    resetMenuLayout: async () => (await browserRuntime()).workerUiPreferences.resetMenuLayout(),
  };
}

export function createOperationsOnlineOrderAcceptanceClient(): Pick<
  OperationsOnlineOrderAcceptanceService,
  'accept'
> {
  const desktop = window.tuxDesktop?.onlineOrders;
  if (desktop !== undefined) {
    return {
      accept: (request, confirmation) => desktop.accept(request.requestId, confirmation),
    };
  }
  return {
    accept: async (request, confirmation) => {
      const runtime = await browserRuntime();
      return new OperationsOnlineOrderAcceptanceService(runtime.orders, {
        now: () => instant(new Date()),
        createUuid: () => crypto.randomUUID(),
      }).accept(request, confirmation);
    },
  };
}

export function createOperationsOrdersClient(): OperationsOrdersClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.orders;
  return {
    loadWorkspace: async (draftScopeId) =>
      (await browserRuntime()).orders.loadWorkspace(draftScopeId),
    startOrderFromCustomerPrefill: async (input) =>
      (await browserRuntime()).orders.startOrderFromCustomerPrefill(input),
    restoreParkedDraft: async (input) => (await browserRuntime()).orders.restoreParkedDraft(input),
    discardParkedDraft: async (input) => (await browserRuntime()).orders.discardParkedDraft(input),
    saveDraft: async (draft) => (await browserRuntime()).orders.saveDraft(draft),
    findCustomerByPhone: async (shopId, normalizedPhone) =>
      (await browserRuntime()).findPreviousDeliveryContact(shopId, normalizedPhone),
    placeOrder: async (draft, placement) => {
      if (
        placement !== undefined &&
        (placement.source !== 'POS' ||
          !Number.isSafeInteger(placement.expectedConfigurationVersion) ||
          placement.expectedConfigurationVersion < 1)
      ) {
        throw new TypeError('Invalid POS checkout configuration version.');
      }
      return (await browserRuntime()).orders.placeOrder(draft, placement);
    },
    reprintOrder: async (orderId) => (await browserRuntime()).orders.reprintOrder(orderId),
  };
}

export function createOperationsOrdersBoardClient(): OperationsOrdersBoardClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.ordersBoard;
  return {
    loadBoard: async () => (await browserRuntime()).ordersBoard.loadBoard(),
    readyForPickup: async (orderId) => (await browserRuntime()).ordersBoard.readyForPickup(orderId),
    dispatchDelivery: async (orderId) =>
      (await browserRuntime()).ordersBoard.dispatchDelivery(orderId),
    markDone: async (orderId, finalPayment) =>
      (await browserRuntime()).ordersBoard.markDone(orderId, finalPayment),
    undoDone: async (orderId) => (await browserRuntime()).ordersBoard.undoDone(orderId),
    cancelOrder: async (input) => (await browserRuntime()).ordersBoard.cancelOrder(input),
    returnDelivery: async (input) => (await browserRuntime()).ordersBoard.returnDelivery(input),
  };
}

export function createOperationsExpensesClient(): OperationsExpensesClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.expenses;
  return {
    loadLedger: async () => (await browserRuntime()).expenses.loadLedger(),
    createExpense: async (input) => (await browserRuntime()).expenses.createExpense(input),
    editExpense: async (input) => (await browserRuntime()).expenses.editExpense(input),
    deleteExpense: async (expenseId) => (await browserRuntime()).expenses.deleteExpense(expenseId),
  };
}

export function createOperationsBulkStockClient(): OperationsBulkStockClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.bulkStock;
  return {
    loadBoard: async () => (await browserRuntime()).bulkStock.loadBoard(),
    loadStockAlerts: async () => (await browserRuntime()).bulkStock.loadStockAlerts(),
    finishOne: async (input) => (await browserRuntime()).bulkStock.finishOne(input),
    addStock: async (input) => (await browserRuntime()).bulkStock.addStock(input),
    undoMovement: async (input) => (await browserRuntime()).bulkStock.undoMovement(input),
  };
}

export function createOperationsEndDayClient(): OperationsEndDayClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.endDay;
  return {
    beginEndDay: async (draftScopeId) => (await browserRuntime()).endDay.beginEndDay(draftScopeId),
    discardDraft: async (draftScopeId, reviewed) => {
      if (reviewed && !navigator.locks && !LEGACY_BROWSER_E2E)
        return err({
          code: 'CONFLICT_ERROR',
          message:
            'This browser cannot safely coordinate local drafts across tabs. Use the original workspace.',
        });
      return (await browserRuntime()).endDay.discardDraft(draftScopeId, reviewed);
    },
    previewReconciliation: async (input) =>
      (await browserRuntime()).endDay.previewReconciliation(input),
    closeDay: async (input) => (await browserRuntime()).closeDay(input),
  };
}

export function createOperationsPurchasesClient(): OperationsPurchasesClient {
  const desktop = window.tuxDesktop;
  if (desktop !== undefined) return desktop.purchases;
  return {
    loadWorkspace: async (scope) => (await browserRuntime()).purchases.loadWorkspace(scope),
    recordPurchase: async (input, scope) => {
      const runtime = await browserRuntime();
      const result = await runtime.purchases.recordPurchase(input, scope);
      void runtime.getState();
      return result;
    },
  };
}
