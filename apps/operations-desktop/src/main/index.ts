import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ApplicationCommandCoordinator,
  ok,
  readPreviousDeliveryContact,
  previousDeliveryContactFromVerifiedOrders,
  assertSafeOfflineDay,
  fetchCanonicalResponse,
  CanonicalTransportUnavailableError,
  CanonicalConfigurationPendingError,
  cacheVerifiedPurchaseProjection,
  parseCanonicalDayState,
  reconcileCanonicalDayRecovery,
  CoordinatedOperationsSessionService,
  OperationsConfigurationSyncService,
  OperationsOnlineOrderAcceptanceService,
  OperationsOnlineOrderInboxService,
  OperationsOrdersBoardService,
  OperationsOrdersService,
  OperationsPurchasesService,
  type OperationsPurchaseScope,
  OperationsWhatsAppService,
  OperationsWorkerAuthenticationService,
  WhatsAppRemoteError,
  WorkerMenuLayoutRetryController,
  WorkerMenuLayoutService,
  WorkerUiPreferencesRetryController,
  WorkerUiPreferencesService,
  type OnlineOrderInboxRemoteGateway,
  type OperationsSessionResult,
  type WhatsAppRemoteGateway,
  type WorkerCredentialStore,
  type WorkerMenuLayoutRemoteGateway,
  type WorkerMenuLayoutSyncIdentity,
  type WorkerUiPreferencesRemoteGateway,
  type WorkerUiPreferencesSyncIdentity,
} from '@tux/application';
import {
  instant,
  parseEntityId,
  parseOrderDraft,
  type DeliveryZoneId,
  type OrderId,
  type ShopId,
} from '@tux/domain';
import type { WorkerUiPreferencesRepository } from '@tux/persistence';
import {
  SqliteOnlineOrderInboxStore,
  SqliteOperationsDatabase,
  SqliteOperatorSessionReadModel,
  SqliteOrderDraftStore,
  SqliteWhatsAppStore,
  SqliteWorkerMenuLayoutStore,
} from '@tux/persistence/sqlite';
import type { TuxSyncHealthSnapshot } from '@tux/platform-contracts';
import {
  buildSyncHealth,
  SupabaseInboundConfigurationProvider,
  SupabaseWorkerAuthenticator,
  type OutboxSyncSummary,
} from '@tux/sync';
import { app, BrowserWindow, dialog, ipcMain, net, Notification } from 'electron';
import {
  createDesktopSupabaseDeviceSessionManager,
  desktopDeviceSessionStore,
  ensureDesktopSupabaseDeviceSession,
  startDesktopAutomaticSync,
  type DesktopAutomaticSyncHandle,
  SupabaseDesktopWorkerMenuLayoutGateway,
  SupabaseDesktopWorkerUiPreferencesGateway,
} from './automaticSync';
import { DesktopPinActivation } from './desktopPinActivation';
import { bootstrapDesktopDevice } from './desktopBootstrap';
import { desktopPublicConfig } from './desktopPublicConfig';
import { desktopDeviceId } from './desktopDeviceId';
import {
  consumeConfirmedUpdate,
  tryStartupUpdate,
  type StartupUpdateStatus,
} from './startupUpdater';
import { startupUpdateNotice, writeStartupUpdateDiagnostic } from './startupUpdateStatus';
import { backupBeforeUpdate, startupUpdateReadiness } from './startupUpdateDatabase';
import { BulkStockIpcRuntime } from './bulkStockIpc';
import { DesktopWhatsAppRemote, parseTuxOperationsApiOrigin } from './desktopWhatsAppRemote';
import { EndDayIpcRuntime } from './endDayIpc';
import { ExpensesIpcRuntime } from './expensesIpc';
import { OnlineOrderInboxIpcRuntime, parseMarkDoneIpcArguments } from './onlineOrderInboxIpc';
import { SupabaseDesktopOnlineOrderOperationsRemote } from './onlineOrderOperationsRemote';
import { ElectronOrderPrinter } from './orderPrinter';
import { NodePbkdf2PinVerifier } from './pinVerifier';
import {
  assertTrustedIpcSender,
  createSecureWebPreferences,
  installOperationsPermissionHandlers,
  parseLoopbackDevelopmentUrl,
} from './security';
import { WhatsAppIpcRuntime } from './whatsappIpc';
import { WhatsAppNotificationFeed } from './whatsappNotificationFeed';
import { WhatsAppNotifications } from './whatsappNotifications';
import { WorkerMenuLayoutIpcRuntime } from './workerMenuLayoutIpc';
import { WorkerUiPreferencesIpcRuntime } from './workerUiPreferencesIpc';

const IPC_PURCHASES_LOAD = 'tux:purchases:load';
const IPC_PURCHASES_RECORD = 'tux:purchases:record';
const IPC_GET_APP_VERSION = 'tux:app:get-version';
const IPC_SESSION_GET_STATE = 'tux:session:get-state';
const IPC_SESSION_SUBMIT_PIN = 'tux:session:submit-pin';
const IPC_SESSION_SIGN_OUT = 'tux:session:sign-out';
const IPC_SYNC_GET_STATUS = 'tux:sync:get-status';
const IPC_SYNC_STATUS_CHANGED = 'tux:sync:status-changed';
const IPC_CANONICAL_CHANGE = 'tux:sync:canonical-change';
const IPC_CATALOG_VERSION_CHANGED = 'tux:catalog:version-changed';
const IPC_ORDERS_LOAD_WORKSPACE = 'tux:orders:load-workspace';
const IPC_ORDERS_START_FROM_PREFILL = 'tux:orders:start-from-prefill';
const IPC_ORDERS_RESTORE_PARKED = 'tux:orders:restore-parked';
const IPC_ORDERS_DISCARD_PARKED = 'tux:orders:discard-parked';
const IPC_ORDERS_SAVE_DRAFT = 'tux:orders:save-draft';
const IPC_ORDERS_FIND_CUSTOMER = 'tux:orders:find-customer';
const IPC_ORDERS_PLACE = 'tux:orders:place';
const IPC_ORDERS_REPRINT = 'tux:orders:reprint';
const IPC_BOARD_LOAD = 'tux:orders-board:load';
const IPC_BOARD_READY_FOR_PICKUP = 'tux:orders-board:ready-for-pickup';
const IPC_BOARD_DISPATCH_DELIVERY = 'tux:orders-board:dispatch-delivery';
const IPC_BOARD_MARK_DONE = 'tux:orders-board:mark-done';
const IPC_BOARD_UNDO_DONE = 'tux:orders-board:undo-done';
const IPC_BOARD_CANCEL = 'tux:orders-board:cancel';
const IPC_BOARD_RETURN = 'tux:orders-board:return';
const IPC_WHATSAPP_SET_NOTIFICATION_VIEW_STATE = 'tux:whatsapp:set-notification-view-state';

let operationsDatabase: SqliteOperationsDatabase | null = null;
let operatorReadModel: SqliteOperatorSessionReadModel | null = null;
let orderDraftStore: SqliteOrderDraftStore | null = null;
let workerMenuLayoutStore: SqliteWorkerMenuLayoutStore | null = null;
let onlineOrderInboxStore: SqliteOnlineOrderInboxStore | null = null;
let sessionService: CoordinatedOperationsSessionService | null = null;
let workerAuthenticationService: OperationsWorkerAuthenticationService | null = null;
let desktopPinActivation: DesktopPinActivation | null = null;
let ordersService: OperationsOrdersService | null = null;
let lookupPreviousDeliveryContact: OperationsOrdersService['findCustomerByPhone'] | null = null;
let ordersBoardService: OperationsOrdersBoardService | null = null;
let expensesIpcRuntime: ExpensesIpcRuntime | null = null;
let purchasesService: OperationsPurchasesService | null = null;
let bulkStockIpcRuntime: BulkStockIpcRuntime | null = null;
let endDayIpcRuntime: EndDayIpcRuntime | null = null;
let onlineOrderInboxIpcRuntime: OnlineOrderInboxIpcRuntime | null = null;
let whatsappStore: SqliteWhatsAppStore | null = null;
let whatsappIpcRuntime: WhatsAppIpcRuntime | null = null;
let desktopWhatsAppRemote: DesktopWhatsAppRemote | null = null;
let whatsappNotificationFeed: WhatsAppNotificationFeed | null = null;
let whatsappNotificationSessionActive = false;
let whatsappNotificationFocusedConversationId: string | null = null;
let workerMenuLayoutIpcRuntime: WorkerMenuLayoutIpcRuntime | null = null;
let workerUiPreferencesIpcRuntime: WorkerUiPreferencesIpcRuntime | null = null;
let automaticSyncScheduler: DesktopAutomaticSyncHandle | null = null;
let workerMenuLayoutRetry: WorkerMenuLayoutRetryController | null = null;
let workerUiPreferencesRetry: WorkerUiPreferencesRetryController | null = null;
let activeWorkerMenuLayoutIdentity: WorkerMenuLayoutSyncIdentity | null = null;
let activeWorkerUiPreferencesIdentity: WorkerUiPreferencesSyncIdentity | null = null;
let syncHealthSnapshot = buildSyncHealth({ remoteConfigured: false }) as TuxSyncHealthSnapshot;
let syncHasRun = false;
let syncLastResult: OutboxSyncSummary | Error | null = null;

function assertObjectPayload(
  value: unknown,
  label: string,
): asserts value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} IPC payload must be an object.`);
  }
}

function updateSyncHealth(input: Parameters<typeof buildSyncHealth>[0]): void {
  syncHealthSnapshot = buildSyncHealth(input) as TuxSyncHealthSnapshot;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(IPC_SYNC_STATUS_CHANGED, syncHealthSnapshot);
  }
}

async function refreshActivePurchaseCache(result: OperationsSessionResult): Promise<void> {
  if (
    !result.ok ||
    result.value.status !== 'ACTIVE' ||
    !purchasesService ||
    !operationsDatabase ||
    !operatorReadModel
  )
    return;
  try {
    const state = result.value;
    const marker = await operationsDatabase.transaction((tx) =>
      tx.businessDays.getCanonicalVerification(state.businessDayId),
    );
    if (!marker || !/^(RECOVERY_ONLY:)?[a-f0-9]{64}$/i.test(marker)) return;
    await automaticSyncScheduler?.flush();
    const session = await operatorReadModel.getOpenWorkerSession(state.businessDayId);
    if (!session || session.workerId !== state.operator.id) return;
    const projection = await purchasesService.paymentProjection({
      shopId: state.shopId,
      businessDayId: state.businessDayId,
      workerId: state.operator.id,
      sessionId: session.id,
    });
    await cacheVerifiedPurchaseProjection(operationsDatabase, state.businessDayId, projection);
  } catch {
    /* no fabricated purchase totals; verified prior baseline remains available */
  }
}
function trackWorkerPersistenceIdentity(result: OperationsSessionResult): void {
  whatsappNotificationSessionActive = result.ok && result.value.status === 'ACTIVE';
  if (!whatsappNotificationSessionActive) whatsappNotificationFocusedConversationId = null;
  if (!result.ok || result.value.status !== 'ACTIVE') {
    activeWorkerMenuLayoutIdentity = null;
    activeWorkerUiPreferencesIdentity = null;
    return;
  }
  const identity = {
    shopId: result.value.shopId,
    workerId: result.value.operator.id,
  };
  activeWorkerMenuLayoutIdentity = identity;
  activeWorkerUiPreferencesIdentity = identity;
  void workerMenuLayoutRetry?.syncActive();
  void workerUiPreferencesRetry?.syncActive();
  void refreshActivePurchaseCache(result);
}

function unavailableWorkerMenuLayoutGateway(): WorkerMenuLayoutRemoteGateway {
  const unavailable = async (): Promise<never> => {
    throw new Error('Remote Worker Menu Layout sync is not configured.');
  };
  return {
    getWorkerMenuLayout: unavailable,
    putWorkerMenuLayout: unavailable,
  };
}

function unavailableWorkerUiPreferencesGateway(): WorkerUiPreferencesRemoteGateway {
  const unavailable = async (): Promise<never> => {
    throw new Error('Remote worker UI preference sync is not configured.');
  };
  return {
    getWorkerUiPreferences: unavailable,
    putWorkerUiPreferences: unavailable,
  };
}

function unavailableOnlineOrderInboxRemote(): OnlineOrderInboxRemoteGateway & {
  fetchRejectedRequests(): Promise<unknown>;
} {
  const unavailable = async (): Promise<never> => {
    throw new Error('Online-order Operations remote is not configured.');
  };
  return {
    fetchActiveRequests: unavailable,
    fetchRejectedRequests: unavailable,
    claim: unavailable,
    release: unavailable,
    reject: unavailable,
  };
}

function unavailableWhatsAppRemote(): WhatsAppRemoteGateway {
  const unavailable = async (): Promise<never> => {
    throw new WhatsAppRemoteError('REMOTE_UNAVAILABLE', 'WhatsApp remote is not configured.');
  };
  return {
    loadInbox: unavailable,
    resolveMessagingTarget: unavailable,
    sendText: unavailable,
    sendMedia: unavailable,
    sendLocation: unavailable,
    sendTemplate: unavailable,
    retryFailedMessage: unavailable,
    getMediaAccess: unavailable,
    markRead: unavailable,
    markUnread: unavailable,
    archive: unavailable,
    setFollowUp: unavailable,
    linkOrder: unavailable,
  };
}

async function initializeOperationsServices(): Promise<void> {
  const databasePath = path.join(app.getPath('userData'), 'tux-operations-v2.sqlite3');
  operationsDatabase = new SqliteOperationsDatabase(databasePath);
  await operationsDatabase.initialize();

  orderDraftStore = new SqliteOrderDraftStore(databasePath);
  await orderDraftStore.initialize();
  workerMenuLayoutStore = new SqliteWorkerMenuLayoutStore(databasePath);
  await workerMenuLayoutStore.initialize();
  operatorReadModel = new SqliteOperatorSessionReadModel(databasePath);

  const runtime = {
    now: () => instant(new Date()),
    createUuid: () => randomUUID(),
  };
  const coordinator = new ApplicationCommandCoordinator();
  const remoteSessionManager = createDesktopSupabaseDeviceSessionManager();
  const deployment = desktopPublicConfig(app.isPackaged);
  const supabaseUrl = deployment?.projectUrl;
  let synchronizeConfiguration: (() => Promise<void>) | undefined;
  let activateConfiguration: ((shopId: ShopId) => Promise<boolean>) | null = null;
  if (remoteSessionManager !== null && supabaseUrl) {
    const configurationService = new OperationsConfigurationSyncService(
      operationsDatabase,
      coordinator,
      new SupabaseInboundConfigurationProvider({
        projectUrl: supabaseUrl,
        session: remoteSessionManager,
      }),
    );
    activateConfiguration = async (shopId) => {
      const result = await configurationService.sync(shopId);
      return (
        (result.status === 'APPLIED' || result.status === 'UP_TO_DATE') && result.version !== null
      );
    };
    let configurationInFlight = false;
    synchronizeConfiguration = async () => {
      if (configurationInFlight) return;
      configurationInFlight = true;
      try {
        const remoteSession = await ensureDesktopSupabaseDeviceSession(remoteSessionManager);
        const result = await configurationService.sync(remoteSession.shopId);
        if (
          (result.status === 'APPLIED' || result.status === 'UP_TO_DATE') &&
          result.version !== null
        ) {
          for (const window of BrowserWindow.getAllWindows()) {
            if (!window.isDestroyed())
              window.webContents.send(IPC_CATALOG_VERSION_CHANGED, {
                shopId: remoteSession.shopId,
                version: result.version,
              });
          }
        }
        if (
          result.status === 'INVALID_REMOTE_CONFIGURATION' ||
          result.status === 'LOCAL_PERSISTENCE_ERROR'
        ) {
          console.error(`TUX remote configuration ${result.status}: ${result.message}`);
        }
        if (result.status !== 'APPLIED' && result.status !== 'UP_TO_DATE')
          throw new Error('Configuration refresh unavailable.');
      } catch (cause) {
        console.warn(
          'TUX remote configuration is unavailable; using the last known-good local snapshot.',
          cause,
        );
        throw cause;
      } finally {
        configurationInFlight = false;
      }
    };
  }

  const pinVerifier = new NodePbkdf2PinVerifier();
  sessionService = new CoordinatedOperationsSessionService(
    operationsDatabase,
    operatorReadModel,
    pinVerifier,
    runtime,
    coordinator,
  );
  const workerCredentialStore: WorkerCredentialStore = {
    put: (worker) =>
      operationsDatabase!.transaction((transaction) => transaction.workers.put(worker)),
    fenceMatchingPin: async (pin) => {
      const state = await sessionService!.getState();
      if (!state.ok || state.value.status === 'CONFIGURATION_REQUIRED') return;
      const workers = await operatorReadModel!.listActiveWorkers(state.value.shopId);
      const matches: Array<(typeof workers)[number]> = [];
      for (const worker of workers) {
        if (await pinVerifier.verify(pin, worker.pinHash)) matches.push(worker);
      }
      if (matches.length === 0) return;
      await operationsDatabase!.transaction(async (transaction) => {
        for (const worker of matches) {
          await transaction.workers.put({ ...worker, active: false });
        }
      });
    },
  };
  const workerAuthenticator =
    remoteSessionManager !== null && supabaseUrl
      ? new SupabaseWorkerAuthenticator({
          projectUrl: supabaseUrl,
          sessionManager: remoteSessionManager,
        })
      : {
          authenticate: async () => ({
            status: 'SERVER_ERROR' as const,
            message: 'Worker authentication backend is not configured.',
          }),
        };
  const reconcileOnlineDay = async (shopId: ShopId) => {
    if (!remoteSessionManager || !supabaseUrl)
      throw new Error('Business Day authority is not configured.');
    return reconcileCanonicalDayRecovery({
      database: operationsDatabase!,
      shopId,
      requireOpeningAuthority: true,
      drainLocalOutbox: async () => {
        await automaticSyncScheduler?.flush();
      },
      readCanonicalState: async (localDayId) => {
        const resolution = await remoteSessionManager.resolveSession();
        if (resolution.status === 'TRANSPORT_UNAVAILABLE')
          throw new CanonicalTransportUnavailableError(resolution.message);
        if (resolution.status !== 'VALID')
          throw new Error('Canonical device authority is not valid.');
        const headers = remoteSessionManager.authorizationHeadersFor(resolution.session);
        const url = new URL('/functions/v1/operations-sync', supabaseUrl);
        url.searchParams.set('snapshot', '1');
        if (localDayId !== null) url.searchParams.set('localDayId', localDayId);
        const response = await fetchCanonicalResponse(() =>
          fetch(url, {
            headers: { ...headers, accept: 'application/json' },
            cache: 'no-store',
            signal: AbortSignal.timeout(10000),
          }),
        );
        return parseCanonicalDayState(await response.json(), shopId);
      },
    });
  };
  const verifyDayBeforeResume = async (shopId: ShopId, offline: boolean) => {
    if (offline) {
      await assertSafeOfflineDay(operationsDatabase!, shopId);
      return true;
    }
    const read = () =>
      coordinator.runExclusive(async () => {
        try {
          return (await reconcileOnlineDay(shopId)).existingDay;
        } catch (cause) {
          if (cause instanceof CanonicalTransportUnavailableError) {
            await assertSafeOfflineDay(operationsDatabase!, shopId);
            return true;
          }
          throw cause;
        }
      });
    try {
      return await read();
    } catch (cause) {
      if (
        cause instanceof CanonicalConfigurationPendingError &&
        cause.minimumVersion !== undefined &&
        activateConfiguration !== null
      ) {
        let refreshed: boolean;
        try {
          refreshed = await activateConfiguration(shopId);
        } catch {
          throw cause;
        }
        if (!refreshed) throw cause;
        return await read();
      }
      throw cause;
    }
  };
  const verifyEndDayAuthority = async (shopId: ShopId): Promise<'ONLINE' | 'OFFLINE'> => {
    try {
      if (!(await reconcileOnlineDay(shopId)).existingDay)
        throw new Error('The active Business Day is not canonical.');
      return 'ONLINE';
    } catch (cause) {
      if (cause instanceof CanonicalTransportUnavailableError) {
        await assertSafeOfflineDay(operationsDatabase!, shopId);
        return 'OFFLINE';
      }
      throw cause;
    }
  };
  let resumedExistingDay = false;
  const guardedAuthenticator = {
    authenticate: async (pin: string) => {
      const result = await workerAuthenticator.authenticate(pin);
      if (result.status === 'AUTHENTICATED' || result.status === 'UNAVAILABLE') {
        try {
          const state = await sessionService!.getState();
          if (!state.ok || state.value.status === 'CONFIGURATION_REQUIRED')
            throw new Error('Restaurant configuration unavailable.');
          resumedExistingDay = await verifyDayBeforeResume(
            state.value.shopId,
            result.status === 'UNAVAILABLE',
          );
        } catch (cause) {
          return {
            status: 'SERVER_ERROR' as const,
            message: cause instanceof Error ? cause.message : 'Business Day recovery required.',
          };
        }
      }
      return result;
    },
  };
  workerAuthenticationService = new OperationsWorkerAuthenticationService(
    sessionService,
    guardedAuthenticator,
    workerCredentialStore,
  );

  desktopPinActivation =
    remoteSessionManager && deployment && activateConfiguration
      ? new DesktopPinActivation({
          session: sessionService,
          authenticateActivated: async (pin) => {
            resumedExistingDay = false;
            const result = await currentWorkerAuthenticationService().submitPin(pin);
            if (result.ok && result.value.status === 'ACTIVE' && !resumedExistingDay) {
              try {
                await verifyDayBeforeResume(result.value.shopId, false);
              } catch (cause) {
                return {
                  ok: false,
                  error: {
                    code: 'REMOTE_SYNC_ERROR',
                    message:
                      cause instanceof Error ? cause.message : 'Business Day recovery required.',
                  },
                };
              }
            }
            return result.ok && result.value.status === 'ACTIVE' && resumedExistingDay
              ? { ok: true, value: { ...result.value, existingDay: true } }
              : result;
          },
          closeLocalSession: () => currentSessionService().signOut(),
          authenticator: workerAuthenticator,
          resolveDevice: () => remoteSessionManager.resolveSession(),
          bootstrap: async (pin, existingDeviceId) =>
            bootstrapDesktopDevice({
              origin: deployment.operationsOrigin,
              deviceId:
                existingDeviceId ??
                (await desktopDeviceId(path.join(app.getPath('userData'), 'tux-device-id'))),
              pin,
            }),
          saveDevice: (session) => desktopDeviceSessionStore().save(session),
          installShop: async (shop) => {
            const activeShops = await operatorReadModel!.listActiveShops();
            await operationsDatabase!.transaction(async (transaction) => {
              for (const prior of activeShops) {
                if (prior.id !== shop.id)
                  throw new Error('This device already belongs to another restaurant.');
              }
              await transaction.shops.put(shop);
            });
          },
          syncConfiguration: activateConfiguration,
          verifyDayBeforeResume,
          listActiveShops: () => operatorReadModel!.listActiveShops(),
        })
      : null;

  onlineOrderInboxStore = new SqliteOnlineOrderInboxStore(databasePath);
  await onlineOrderInboxStore.initialize();
  const onlineOrderInboxRemote =
    remoteSessionManager !== null && supabaseUrl
      ? new SupabaseDesktopOnlineOrderOperationsRemote({
          projectUrl: supabaseUrl,
          sessionManager: remoteSessionManager,
        })
      : unavailableOnlineOrderInboxRemote();
  const onlineOrderInboxService = new OperationsOnlineOrderInboxService({
    getActiveShopId: resolveOnlineOrderInboxShopId,
    store: onlineOrderInboxStore,
    remote: onlineOrderInboxRemote,
  });

  whatsappStore = new SqliteWhatsAppStore(databasePath);
  await whatsappStore.initialize();
  desktopWhatsAppRemote = null;
  let whatsappRemote: WhatsAppRemoteGateway = unavailableWhatsAppRemote();
  const operationsApiOrigin = deployment?.operationsOrigin;
  if (remoteSessionManager !== null && operationsApiOrigin) {
    try {
      desktopWhatsAppRemote = new DesktopWhatsAppRemote({
        apiOrigin: parseTuxOperationsApiOrigin(operationsApiOrigin),
        sessionManager: remoteSessionManager,
      });
      whatsappRemote = desktopWhatsAppRemote;
    } catch {
      desktopWhatsAppRemote = null;
      console.error(
        'TUX WhatsApp remote configuration is invalid; WhatsApp will remain unavailable.',
      );
    }
  }
  const whatsappService = new OperationsWhatsAppService(
    whatsappRemote,
    whatsappStore,
    { getState: () => sessionService!.getState() },
    runtime.now,
    operationsDatabase,
  );
  whatsappIpcRuntime = new WhatsAppIpcRuntime({ service: whatsappService });
  trackWorkerPersistenceIdentity(
    await (desktopPinActivation?.getState() ?? sessionService.getState()),
  );

  const preferencesRepository: WorkerUiPreferencesRepository = {
    get: (shopId, workerId) =>
      operationsDatabase!.transaction((transaction) =>
        transaction.workerUiPreferences.get(shopId, workerId),
      ),
    put: (preferences) =>
      operationsDatabase!.transaction((transaction) =>
        transaction.workerUiPreferences.put(preferences),
      ),
    delete: (shopId, workerId) =>
      operationsDatabase!.transaction((transaction) =>
        transaction.workerUiPreferences.delete(shopId, workerId),
      ),
  };
  const preferencesGateway =
    remoteSessionManager !== null && supabaseUrl
      ? new SupabaseDesktopWorkerUiPreferencesGateway({
          projectUrl: supabaseUrl,
          sessionManager: remoteSessionManager,
        })
      : unavailableWorkerUiPreferencesGateway();
  const preferencesService = new WorkerUiPreferencesService(
    preferencesRepository,
    preferencesGateway,
    runtime.now,
  );
  workerUiPreferencesIpcRuntime = new WorkerUiPreferencesIpcRuntime({
    getSessionState: () => sessionService!.getState(),
    repository: preferencesRepository,
    service: preferencesService,
    onChanged: () => void workerUiPreferencesRetry?.syncActive(),
  });

  const menuLayoutGateway =
    remoteSessionManager !== null && supabaseUrl
      ? new SupabaseDesktopWorkerMenuLayoutGateway({
          projectUrl: supabaseUrl,
          sessionManager: remoteSessionManager,
        })
      : unavailableWorkerMenuLayoutGateway();
  const menuLayoutService = new WorkerMenuLayoutService(
    workerMenuLayoutStore,
    menuLayoutGateway,
    { getWorkerMenuLayoutCatalog: (shopId) => workerMenuLayoutStore!.getCatalog(shopId) },
    runtime.now,
  );
  workerMenuLayoutIpcRuntime = new WorkerMenuLayoutIpcRuntime({
    getSessionState: () => sessionService!.getState(),
    service: menuLayoutService,
    onChanged: () => void workerMenuLayoutRetry?.syncActive(),
  });

  if (remoteSessionManager !== null && supabaseUrl) {
    workerMenuLayoutRetry = new WorkerMenuLayoutRetryController(
      menuLayoutService,
      () => activeWorkerMenuLayoutIdentity,
    );
    workerUiPreferencesRetry = new WorkerUiPreferencesRetryController(
      preferencesService,
      () => activeWorkerUiPreferencesIdentity,
    );
    workerMenuLayoutRetry.start();
    workerUiPreferencesRetry.start();
    trackWorkerPersistenceIdentity(
      await (desktopPinActivation?.getState() ?? sessionService.getState()),
    );
  }

  ordersService = new OperationsOrdersService(
    operationsDatabase,
    operatorReadModel,
    orderDraftStore,
    runtime,
    coordinator,
    new ElectronOrderPrinter(),
  );
  onlineOrderInboxIpcRuntime = new OnlineOrderInboxIpcRuntime({
    service: onlineOrderInboxService,
    readRejected: () => onlineOrderInboxRemote.fetchRejectedRequests(),
    getRejectedScope: async () => {
      const state = await currentSessionService().getState();
      if (!state.ok || state.value.status !== 'ACTIVE')
        throw new Error('Sign in before reading rejected online orders.');
      return state.value.shopId;
    },
    acceptance: new OperationsOnlineOrderAcceptanceService(ordersService, runtime),
    acceptanceStore: onlineOrderInboxStore,
    getActiveShopId: resolveOnlineOrderInboxShopId,
    findCommittedOnlineOrder: async (shopId, processingOrderId) => {
      const orderId = parseEntityId<OrderId>(processingOrderId);
      const order = await operationsDatabase!.transaction((transaction) =>
        transaction.orders.getById(orderId),
      );
      return order !== null && order.shopId === shopId && order.source === 'ONLINE';
    },
  });
  ordersBoardService = new OperationsOrdersBoardService(
    operationsDatabase,
    operatorReadModel,
    runtime,
    coordinator,
  );
  expensesIpcRuntime = await ExpensesIpcRuntime.create({
    databasePath,
    database: operationsDatabase,
    readModel: operatorReadModel,
    runtime,
    coordinator,
  });
  bulkStockIpcRuntime = await BulkStockIpcRuntime.create({
    databasePath,
    database: operationsDatabase,
    readModel: operatorReadModel,
    runtime,
    coordinator,
  });
  lookupPreviousDeliveryContact = async (shopId, phone) => {
    const state = await currentSessionService().getState();
    if (
      !state.ok ||
      state.value.status !== 'ACTIVE' ||
      state.value.shopId !== shopId ||
      state.value.recoveryOnly
    )
      return ok(null);
    const businessDayId = state.value.businessDayId;
    const workerSession = await operatorReadModel!.getOpenWorkerSession(businessDayId);
    if (!workerSession || workerSession.workerId !== state.value.operator.id) return ok(null);
    // Only verified and fully drained local records may be suggested if the
    // remote transport is truly offline. No fallback on denial or no-match.
    const verifiedOffline = async () =>
      operationsDatabase!.transaction(async (tx) => {
        const marker = await tx.businessDays.getCanonicalVerification(businessDayId);
        if (
          !marker ||
          !/^[a-f0-9]{64}$/i.test(marker) ||
          (await tx.outbox.getDeliveryStatus()).pendingCount !== 0
        )
          return ok(null);
        const orders = await tx.orders.listByBusinessDay(businessDayId);
        return ok(previousDeliveryContactFromVerifiedOrders(orders, shopId, phone));
      });
    if (!remoteSessionManager || !supabaseUrl) return ok(null);
    try {
      const resolution = await remoteSessionManager.resolveSession();
      if (resolution.status === 'TRANSPORT_UNAVAILABLE') return verifiedOffline();
      if (resolution.status !== 'VALID' || resolution.session.shopId !== shopId) return ok(null);
      const url = new URL('/functions/v1/operations-customer-contact', supabaseUrl);
      if (url.protocol !== 'https:') return ok(null);
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            ...remoteSessionManager.authorizationHeadersFor(resolution.session),
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            shopId,
            workerSessionId: workerSession.id,
            workerId: workerSession.workerId,
            businessDayId,
            phone,
          }),
          cache: 'no-store',
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        return verifiedOffline();
      }
      return ok(await readPreviousDeliveryContact(response, shopId, phone));
    } catch {
      return ok(null);
    }
  };
  purchasesService = new OperationsPurchasesService(
    async () => {
      const state = await currentSessionService().getState();
      if (!state.ok || state.value.status !== 'ACTIVE')
        throw new Error('Sign in before recording purchases.');
      const businessDayId = state.value.businessDayId;
      const marker = await operationsDatabase!.transaction((tx) =>
        tx.businessDays.getCanonicalVerification(businessDayId),
      );
      if (marker === 'CONFLICT' || marker?.startsWith('RECOVERY_ONLY'))
        throw new Error(
          'Business Day recovery required; reconcile and close before recording purchases.',
        );
      const workerSession = await operatorReadModel?.getOpenWorkerSession(
        state.value.businessDayId,
      );
      if (!workerSession || workerSession.workerId !== state.value.operator.id)
        throw new Error('Worker session unavailable.');
      return {
        shopId: state.value.shopId,
        sessionId: workerSession.id,
        workerId: workerSession.workerId,
        businessDayId: state.value.businessDayId,
      };
    },
    async (method, query, body) => {
      if (!remoteSessionManager || !supabaseUrl)
        throw new Error('Purchases require a connected shop.');
      const origin = new URL(supabaseUrl);
      if (origin.protocol !== 'https:') throw new Error('Purchases require HTTPS.');
      const headers = await remoteSessionManager.authorizationHeaders();
      const response = await fetch(
        origin.origin + '/functions/v1/operations-purchases' + (query ? '?' + query : ''),
        {
          method,
          headers: {
            ...headers,
            accept: 'application/json',
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(10000),
          cache: 'no-store',
        },
      );
      if (response.status >= 500) throw new Error('Purchase service did not confirm the response.');
      return response.json();
    },
  );
  endDayIpcRuntime = await EndDayIpcRuntime.create({
    ...(remoteSessionManager && supabaseUrl
      ? {
          afterClose: async () => (await automaticSyncScheduler?.flush()) ?? null,
          pendingAfterClose: async () =>
            operationsDatabase!.transaction(
              async (tx) => (await tx.outbox.getDeliveryStatus()).pendingCount > 0,
            ),
        }
      : {}),
    databasePath,
    database: operationsDatabase,
    readModel: operatorReadModel,
    draftStore: orderDraftStore,
    runtime,
    coordinator,
    ...(remoteSessionManager && supabaseUrl
      ? {
          purchasePaymentsProvider: (identity) => purchasesService!.paymentProjection(identity),
          verifyCanonicalDay: verifyEndDayAuthority,
        }
      : {}),
  });

  syncHasRun = false;
  syncLastResult = null;
  updateSyncHealth({ remoteConfigured: false });
  automaticSyncScheduler = startDesktopAutomaticSync({
    database: operationsDatabase,
    now: runtime.now,
    ...(remoteSessionManager === null ? {} : { sessionManager: remoteSessionManager }),
    ...(synchronizeConfiguration ? { refreshConfiguration: synchronizeConfiguration } : {}),
    onConfigured: () => updateSyncHealth({ remoteConfigured: true }),
    onCanonicalChange: (change) => {
      for (const window of BrowserWindow.getAllWindows())
        if (!window.isDestroyed()) window.webContents.send(IPC_CANONICAL_CHANGE, change);
    },
    onStart: () =>
      updateSyncHealth({
        remoteConfigured: true,
        syncing: true,
        hasRun: syncHasRun,
        lastResult: syncLastResult,
      }),
    onResult: (result) => {
      syncHasRun = true;
      syncLastResult = result;
      updateSyncHealth({
        remoteConfigured: true,
        hasRun: true,
        lastResult: result,
      });
    },
  });
}

function currentSessionService(): CoordinatedOperationsSessionService {
  if (sessionService === null) {
    throw new Error('Operations session service has not been initialized.');
  }
  return sessionService;
}

async function resolveOnlineOrderInboxShopId(): Promise<ShopId> {
  const state = await currentSessionService().getState();
  if (!state.ok) {
    throw new Error('Could not resolve the active shop for the online-order inbox.');
  }
  if (state.value.status === 'CONFIGURATION_REQUIRED') {
    throw new Error('Online-order inbox requires an activated Operations shop configuration.');
  }
  return state.value.shopId;
}

function currentWorkerAuthenticationService(): OperationsWorkerAuthenticationService {
  if (workerAuthenticationService === null) {
    throw new Error('Worker authentication service has not been initialized.');
  }
  return workerAuthenticationService;
}

function currentOrdersService(): OperationsOrdersService {
  if (ordersService === null) {
    throw new Error('Operations Orders service has not been initialized.');
  }
  return ordersService;
}

function currentOrdersBoardService(): OperationsOrdersBoardService {
  if (ordersBoardService === null) {
    throw new Error('Operations Orders Board service has not been initialized.');
  }
  return ordersBoardService;
}

function registerIpcHandlers(window: BrowserWindow): void {
  for (const channel of [
    IPC_PURCHASES_LOAD,
    IPC_PURCHASES_RECORD,
    IPC_GET_APP_VERSION,
    IPC_SESSION_GET_STATE,
    IPC_SESSION_SUBMIT_PIN,
    IPC_SESSION_SIGN_OUT,
    IPC_SYNC_GET_STATUS,
    IPC_ORDERS_LOAD_WORKSPACE,
    IPC_ORDERS_START_FROM_PREFILL,
    IPC_ORDERS_RESTORE_PARKED,
    IPC_ORDERS_DISCARD_PARKED,
    IPC_ORDERS_SAVE_DRAFT,
    IPC_ORDERS_FIND_CUSTOMER,
    IPC_ORDERS_PLACE,
    IPC_ORDERS_REPRINT,
    IPC_BOARD_LOAD,
    IPC_BOARD_READY_FOR_PICKUP,
    IPC_BOARD_DISPATCH_DELIVERY,
    IPC_BOARD_MARK_DONE,
    IPC_BOARD_UNDO_DONE,
    IPC_BOARD_CANCEL,
    IPC_BOARD_RETURN,
    IPC_WHATSAPP_SET_NOTIFICATION_VIEW_STATE,
  ]) {
    ipcMain.removeHandler(channel);
  }

  ipcMain.handle(IPC_PURCHASES_LOAD, async (event, scope: OperationsPurchaseScope) => {
    assertTrustedIpcSender(event, window.webContents.id);
    if (!purchasesService) throw new Error('Purchases unavailable.');
    return purchasesService.loadWorkspace(scope);
  });
  ipcMain.handle(
    IPC_PURCHASES_RECORD,
    async (event, input: unknown, scope: OperationsPurchaseScope) => {
      assertTrustedIpcSender(event, window.webContents.id);
      if (!purchasesService) throw new Error('Purchases unavailable.');
      const recorded = await purchasesService.recordPurchase(input, scope);
      void currentSessionService().getState().then(refreshActivePurchaseCache);
      return recorded;
    },
  );
  ipcMain.handle(IPC_GET_APP_VERSION, (event) => {
    assertTrustedIpcSender(event, window.webContents.id);
    return app.getVersion();
  });
  ipcMain.handle(IPC_SYNC_GET_STATUS, (event) => {
    assertTrustedIpcSender(event, window.webContents.id);
    return syncHealthSnapshot;
  });
  ipcMain.handle(IPC_SESSION_GET_STATE, async (event) => {
    assertTrustedIpcSender(event, window.webContents.id);
    const result = await (desktopPinActivation?.getState() ?? currentSessionService().getState());
    trackWorkerPersistenceIdentity(result);
    return result;
  });
  ipcMain.handle(IPC_SESSION_SUBMIT_PIN, async (event, pin: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    if (typeof pin !== 'string') throw new TypeError('PIN IPC payload must be a string.');
    const result =
      desktopPinActivation === null
        ? await currentWorkerAuthenticationService().submitPin(pin)
        : await desktopPinActivation.submitPin(pin);
    trackWorkerPersistenceIdentity(result);
    return result;
  });
  ipcMain.handle(IPC_SESSION_SIGN_OUT, async (event) => {
    assertTrustedIpcSender(event, window.webContents.id);
    const result = await currentSessionService().signOut();
    trackWorkerPersistenceIdentity(result);
    return result;
  });
  ipcMain.handle(IPC_WHATSAPP_SET_NOTIFICATION_VIEW_STATE, (event, input: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    assertObjectPayload(input, 'WhatsApp notification view state');
    if (Object.keys(input).some((key) => key !== 'focusedConversationId')) {
      throw new TypeError('WhatsApp notification view-state IPC payload is invalid.');
    }
    const focusedConversationId = input['focusedConversationId'];
    if (
      focusedConversationId !== null &&
      (typeof focusedConversationId !== 'string' || focusedConversationId.trim().length === 0)
    ) {
      throw new TypeError('WhatsApp notification view-state IPC payload is invalid.');
    }
    whatsappNotificationFocusedConversationId = focusedConversationId as string | null;
  });
  ipcMain.handle(IPC_ORDERS_LOAD_WORKSPACE, async (event, draftScopeId: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    if (typeof draftScopeId !== 'string') {
      throw new TypeError('Orders draft-scope IPC payload must be a string.');
    }
    return currentOrdersService().loadWorkspace(draftScopeId);
  });
  ipcMain.handle(IPC_ORDERS_START_FROM_PREFILL, async (event, input: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    assertObjectPayload(input, 'Orders customer prefill');
    const prefill = input['prefill'];
    assertObjectPayload(prefill, 'Orders customer prefill values');
    if (
      typeof input['draftScopeId'] !== 'string' ||
      typeof input['parkCurrent'] !== 'boolean' ||
      typeof prefill['normalizedPhone'] !== 'string' ||
      typeof prefill['displayPhone'] !== 'string' ||
      typeof prefill['customerName'] !== 'string' ||
      (prefill['address'] !== null && typeof prefill['address'] !== 'string') ||
      (prefill['zoneId'] !== null && typeof prefill['zoneId'] !== 'string')
    ) {
      throw new TypeError('Orders customer-prefill IPC payload is invalid.');
    }
    return currentOrdersService().startOrderFromCustomerPrefill({
      draftScopeId: input['draftScopeId'],
      parkCurrent: input['parkCurrent'],
      prefill: {
        normalizedPhone: prefill['normalizedPhone'],
        displayPhone: prefill['displayPhone'],
        customerName: prefill['customerName'],
        address: prefill['address'] as string | null,
        zoneId:
          prefill['zoneId'] === null ? null : parseEntityId<DeliveryZoneId>(prefill['zoneId']),
      },
    });
  });
  ipcMain.handle(IPC_ORDERS_RESTORE_PARKED, async (event, input: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    assertObjectPayload(input, 'Orders parked restore');
    if (
      typeof input['draftScopeId'] !== 'string' ||
      typeof input['parkedDraftId'] !== 'string' ||
      typeof input['parkCurrent'] !== 'boolean'
    ) {
      throw new TypeError('Orders parked-restore IPC payload is invalid.');
    }
    return currentOrdersService().restoreParkedDraft({
      draftScopeId: input['draftScopeId'],
      parkedDraftId: input['parkedDraftId'],
      parkCurrent: input['parkCurrent'],
    });
  });
  ipcMain.handle(IPC_ORDERS_DISCARD_PARKED, async (event, input: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    assertObjectPayload(input, 'Orders parked discard');
    if (typeof input['parkedDraftId'] !== 'string') {
      throw new TypeError('Orders parked-discard IPC payload is invalid.');
    }
    return currentOrdersService().discardParkedDraft({ parkedDraftId: input['parkedDraftId'] });
  });
  ipcMain.handle(IPC_ORDERS_SAVE_DRAFT, async (event, draft: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    return currentOrdersService().saveDraft(parseOrderDraft(draft));
  });
  ipcMain.handle(
    IPC_ORDERS_FIND_CUSTOMER,
    async (event, shopId: unknown, normalizedPhone: unknown) => {
      assertTrustedIpcSender(event, window.webContents.id);
      if (typeof shopId !== 'string' || typeof normalizedPhone !== 'string') {
        throw new TypeError('Customer lookup IPC payload is invalid.');
      }
      return lookupPreviousDeliveryContact
        ? lookupPreviousDeliveryContact(parseEntityId<ShopId>(shopId), normalizedPhone)
        : ok(null);
    },
  );
  ipcMain.handle(IPC_ORDERS_PLACE, async (event, draft: unknown, placement: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    // Renderer may only initiate POS placement. Online acceptance has its own trusted owner.
    if (placement !== undefined) {
      assertObjectPayload(placement, 'Orders POS placement');
      if (
        Object.keys(placement).some(
          (key) => key !== 'source' && key !== 'expectedConfigurationVersion',
        ) ||
        placement.source !== 'POS' ||
        typeof placement.expectedConfigurationVersion !== 'number' ||
        !Number.isSafeInteger(placement.expectedConfigurationVersion) ||
        placement.expectedConfigurationVersion < 1
      ) {
        throw new TypeError('Invalid POS checkout configuration version.');
      }
      return currentOrdersService().placeOrder(parseOrderDraft(draft), {
        source: 'POS',
        expectedConfigurationVersion: placement.expectedConfigurationVersion,
      });
    }
    return currentOrdersService().placeOrder(parseOrderDraft(draft));
  });
  ipcMain.handle(IPC_ORDERS_REPRINT, async (event, orderId: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    if (typeof orderId !== 'string') {
      throw new TypeError('Order reprint IPC payload must be an Order ID string.');
    }
    return currentOrdersService().reprintOrder(parseEntityId<OrderId>(orderId));
  });
  ipcMain.handle(IPC_BOARD_LOAD, async (event) => {
    assertTrustedIpcSender(event, window.webContents.id);
    return currentOrdersBoardService().loadBoard();
  });
  ipcMain.handle(IPC_BOARD_DISPATCH_DELIVERY, async (event, orderId: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    if (typeof orderId !== 'string') throw new TypeError('Order ID must be a string.');
    return currentOrdersBoardService().dispatchDelivery(parseEntityId<OrderId>(orderId));
  });
  ipcMain.handle(IPC_BOARD_READY_FOR_PICKUP, async (event, orderId: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    if (typeof orderId !== 'string') throw new TypeError('Order ID must be a string.');
    return currentOrdersBoardService().readyForPickup(parseEntityId<OrderId>(orderId));
  });
  ipcMain.handle(IPC_BOARD_MARK_DONE, async (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event, window.webContents.id);
    const { orderId, finalPayment } = parseMarkDoneIpcArguments(args);
    return finalPayment === undefined
      ? currentOrdersBoardService().markDone(orderId)
      : currentOrdersBoardService().markDone(orderId, finalPayment);
  });
  ipcMain.handle(IPC_BOARD_UNDO_DONE, async (event, orderId: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    if (typeof orderId !== 'string') throw new TypeError('Order ID must be a string.');
    return currentOrdersBoardService().undoDone(parseEntityId<OrderId>(orderId));
  });
  ipcMain.handle(IPC_BOARD_CANCEL, async (event, input: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    assertObjectPayload(input, 'Cancel order');
    if (
      typeof input['orderId'] !== 'string' ||
      typeof input['foodPrepared'] !== 'boolean' ||
      typeof input['reason'] !== 'string' ||
      (input['reasonCodeId'] !== undefined && typeof input['reasonCodeId'] !== 'string') ||
      (input['note'] !== undefined && typeof input['note'] !== 'string')
    ) {
      throw new TypeError('Cancel order IPC payload is invalid.');
    }
    return currentOrdersBoardService().cancelOrder({
      orderId: parseEntityId<OrderId>(input['orderId']),
      foodPrepared: input['foodPrepared'],
      reason: input['reason'],
      ...(typeof input['reasonCodeId'] === 'string' ? { reasonCodeId: input['reasonCodeId'] } : {}),
      ...(typeof input['note'] === 'string' ? { note: input['note'] } : {}),
    });
  });
  ipcMain.handle(IPC_BOARD_RETURN, async (event, input: unknown) => {
    assertTrustedIpcSender(event, window.webContents.id);
    assertObjectPayload(input, 'Return Delivery');
    if (
      typeof input['orderId'] !== 'string' ||
      typeof input['reason'] !== 'string' ||
      (input['reasonCodeId'] !== undefined && typeof input['reasonCodeId'] !== 'string') ||
      (input['note'] !== undefined && typeof input['note'] !== 'string')
    ) {
      throw new TypeError('Return Delivery IPC payload is invalid.');
    }
    return currentOrdersBoardService().returnDelivery({
      orderId: parseEntityId<OrderId>(input['orderId']),
      reason: input['reason'],
      ...(typeof input['reasonCodeId'] === 'string' ? { reasonCodeId: input['reasonCodeId'] } : {}),
      ...(typeof input['note'] === 'string' ? { note: input['note'] } : {}),
    });
  });

  if (workerMenuLayoutIpcRuntime === null) {
    throw new Error('Worker Menu Layout IPC runtime has not been initialized.');
  }
  if (workerUiPreferencesIpcRuntime === null) {
    throw new Error('Worker UI Preferences IPC runtime has not been initialized.');
  }
  if (expensesIpcRuntime === null) {
    throw new Error('Operations Expenses IPC runtime has not been initialized.');
  }
  if (bulkStockIpcRuntime === null) {
    throw new Error('Operations Bulk Stock IPC runtime has not been initialized.');
  }
  if (endDayIpcRuntime === null) {
    throw new Error('Operations End Day IPC runtime has not been initialized.');
  }
  if (onlineOrderInboxIpcRuntime === null) {
    throw new Error('Online-order inbox IPC runtime has not been initialized.');
  }
  if (whatsappIpcRuntime === null) {
    throw new Error('Operations WhatsApp IPC runtime has not been initialized.');
  }
  workerMenuLayoutIpcRuntime.register(window);
  workerUiPreferencesIpcRuntime.register(window);
  expensesIpcRuntime.register(window);
  bulkStockIpcRuntime.register(window);
  endDayIpcRuntime.register(window);
  onlineOrderInboxIpcRuntime.register(window);
  whatsappIpcRuntime.register(window);
}

async function createMainWindow(): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 640,
    show: false,
    backgroundColor: '#f4f1eb',
    webPreferences: createSecureWebPreferences(path.join(__dirname, '../preload/index.js')),
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  registerIpcHandlers(window);

  if (desktopWhatsAppRemote !== null) {
    const notifications = new WhatsAppNotifications({
      getContext: () => ({
        sessionActive: whatsappNotificationSessionActive,
        focusedConversationId: whatsappNotificationFocusedConversationId,
        windowFocused: window.isFocused(),
      }),
      show: (presentation) => {
        new Notification({
          title: presentation.title,
          body: presentation.body,
        }).show();
      },
      reportError: (error) => console.warn('TUX WhatsApp notification display failed.', error),
    });
    whatsappNotificationFeed?.stop();
    whatsappNotificationFeed = new WhatsAppNotificationFeed({
      load: (cursor) => desktopWhatsAppRemote!.loadNotificationFeed(cursor),
      notifications,
      isSessionActive: () => whatsappNotificationSessionActive,
      reportError: (error) => console.warn('TUX WhatsApp notification feed failed.', error),
    });
    whatsappNotificationFeed.start();
    window.once('closed', () => {
      whatsappNotificationFeed?.stop();
      whatsappNotificationFeed = null;
      whatsappNotificationFocusedConversationId = null;
    });
  }

  const developmentUrl = app.isPackaged ? undefined : process.env['TUX_OPERATIONS_DEV_URL'];
  if (developmentUrl === undefined || developmentUrl.trim() === '') {
    const rendererPath = path.join(__dirname, '../../../operations/dist/index.html');
    installOperationsPermissionHandlers(
      window.webContents.session,
      window.webContents.id,
      pathToFileURL(rendererPath).toString(),
    );
    await window.loadFile(rendererPath);
  } else {
    const trustedDevelopmentUrl = parseLoopbackDevelopmentUrl(developmentUrl);
    installOperationsPermissionHandlers(
      window.webContents.session,
      window.webContents.id,
      trustedDevelopmentUrl,
    );
    await window.loadURL(trustedDevelopmentUrl);
  }

  return window;
}

let startupInProgress = true;

async function updateBeforeOpeningOperations(): Promise<boolean> {
  const feed = desktopPublicConfig(app.isPackaged)?.updateFeed ?? null;
  if (!app.isPackaged || process.platform !== 'win32' || feed === null) return false;
  const root = app.getPath('userData');
  const database = path.join(root, 'tux-operations-v2.sqlite3');
  let updateWindow: BrowserWindow | null = null;
  let latestProgress = 0;
  let checking = true;
  let latestStatus: StartupUpdateStatus = 'DISABLED';
  const displayProgress = () => {
    if (updateWindow && !updateWindow.isDestroyed() && !updateWindow.webContents.isLoading()) {
      // Only static strings and a clamped integer. No manifest text or URLs.
      void updateWindow.webContents
        .executeJavaScript(
          checking
            ? `document.querySelector('h1').textContent='Checking for updates';document.querySelector('#arabic').textContent='جارٍ التحقق من التحديثات';document.querySelector('progress').removeAttribute('value');document.querySelector('#percent').textContent='';`
            : `document.querySelector('h1').textContent='Please wait, the system is updating';document.querySelector('#arabic').textContent='برجاء الانتظار، جارٍ تحديث النظام';document.querySelector('progress').value=${latestProgress};document.querySelector('#percent').textContent='${latestProgress}%';`,
        )
        .catch(() => undefined);
    }
  };
  const showUpdateWindow = () => {
    if (updateWindow) return;
    updateWindow = new BrowserWindow({
      width: 400,
      height: 285,
      resizable: false,
      closable: false,
      minimizable: false,
      backgroundColor: '#ffffff',
      autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    updateWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    updateWindow.webContents.on('will-navigate', (event) => event.preventDefault());
    updateWindow.webContents.once('did-finish-load', displayProgress);
    const html =
      '<!doctype html><meta charset="utf-8"><title>TUX Operations update</title><style>body{font:15px system-ui;margin:32px;color:#171717}h1{font-size:21px;margin:0 0 12px}p{color:#555}progress{width:100%;height:13px;accent-color:#252525}#percent{font-weight:600;margin-top:8px}</style><h1>Checking for updates</h1><p id="arabic" lang="ar" dir="rtl">جارٍ التحقق من التحديثات</p><progress max="100"></progress><p id="percent"></p>';
    void updateWindow
      .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      .catch(() => undefined);
  };
  const result = await tryStartupUpdate({
    currentVersion: app.getVersion(),
    feed,
    directory: path.join(root, 'updates'),
    isQuiet: () => startupUpdateReadiness(database),
    online: () => net.isOnline(),
    backup: () => backupBeforeUpdate(database, path.join(root, 'update-backups')),
    status: (status) => {
      latestStatus = status;
      if (status === 'CHECKING') {
        checking = true;
        showUpdateWindow();
        displayProgress();
      }
    },
    progress: (percent) => {
      checking = false;
      latestProgress = Math.max(0, Math.min(100, Math.floor(percent)));
      showUpdateWindow();
      displayProgress();
    },
    launch: async (installer) => {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(installer, ['/S', '--updated', '--force-run'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      });
    },
  });
  const window = updateWindow as BrowserWindow | null;
  if (window && !window.isDestroyed()) window.destroy();
  await writeStartupUpdateDiagnostic(path.join(root, 'updates'), app.getVersion(), latestStatus);
  // A non-blocking local notification does not trap the worker or trigger an
  // unsafe update from a live session. Reopening on a quiet startup is the retry.
  const notice = startupUpdateNotice(latestStatus);
  if (result === 'CONTINUE' && notice && Notification.isSupported()) {
    try {
      new Notification({ ...notice, silent: true }).show();
    } catch {
      /* OS notifications are optional */
    }
  }
  return result === 'INSTALLING';
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  void app.whenReady().then(async () => {
    if (await updateBeforeOpeningOperations()) {
      app.quit();
      return;
    }
    try {
      await initializeOperationsServices();
    } catch (error) {
      // Fail closed on local opening/migration failures; never reset local orders.
      console.error('TUX Operations startup could not open local storage.', error);
      dialog.showErrorBox(
        'TUX Operations could not start',
        'Local storage could not be opened safely. Do not delete the database or reinstall to reset data. Contact the owner for recovery.\n\nتعذر فتح البيانات المحلية بأمان. لا تحذف البيانات أو تعيد تثبيت التطبيق لمسحها. تواصل مع المسؤول لاستعادة البيانات.',
      );
      app.quit();
      return;
    }
    if (
      app.isPackaged &&
      process.platform === 'win32' &&
      (await consumeConfirmedUpdate(
        path.join(app.getPath('userData'), 'updates'),
        app.getVersion(),
      ))
    ) {
      const updatedWindow = new BrowserWindow({
        width: 400,
        height: 190,
        resizable: false,
        autoHideMenuBar: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      updatedWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      updatedWindow.webContents.on('will-navigate', (event) => event.preventDefault());
      const html =
        '<!doctype html><meta charset="utf-8"><title>TUX Operations</title><style>body{font:18px system-ui;margin:28px;color:#171717}</style><h2>System updated</h2><p lang="ar" dir="rtl">تم تحديث النظام بنجاح</p>';
      try {
        await updatedWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
        await new Promise<void>((resolve) => setTimeout(resolve, 1600));
      } catch {
        // A notification failure must never block Operations.
      } finally {
        if (!updatedWindow.isDestroyed()) updatedWindow.destroy();
      }
    }
    await createMainWindow();
    startupInProgress = false;
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
    });
  });
}

app.on('before-quit', () => {
  whatsappNotificationFeed?.stop();
  whatsappNotificationFeed = null;
  whatsappNotificationFocusedConversationId = null;
  whatsappNotificationSessionActive = false;
  desktopWhatsAppRemote = null;
  workerMenuLayoutRetry?.stop();
  workerMenuLayoutRetry = null;
  workerUiPreferencesRetry?.stop();
  workerUiPreferencesRetry = null;
  activeWorkerMenuLayoutIdentity = null;
  activeWorkerUiPreferencesIdentity = null;
  workerMenuLayoutIpcRuntime?.close();
  workerMenuLayoutIpcRuntime = null;
  workerUiPreferencesIpcRuntime?.close();
  workerUiPreferencesIpcRuntime = null;
  onlineOrderInboxIpcRuntime?.close();
  whatsappIpcRuntime?.close();
  void onlineOrderInboxStore?.close();
  void whatsappStore?.close();
  automaticSyncScheduler?.stop();
  void endDayIpcRuntime?.close();
  void bulkStockIpcRuntime?.close();
  void expensesIpcRuntime?.close();
  void operatorReadModel?.close();
  void orderDraftStore?.close();
  void workerMenuLayoutStore?.close();
  void operationsDatabase?.close();
  automaticSyncScheduler = null;
  onlineOrderInboxIpcRuntime = null;
  onlineOrderInboxStore = null;
  whatsappIpcRuntime = null;
  whatsappStore = null;
  endDayIpcRuntime = null;
  purchasesService = null;
  bulkStockIpcRuntime = null;
  expensesIpcRuntime = null;
  operatorReadModel = null;
  orderDraftStore = null;
  workerMenuLayoutStore = null;
  operationsDatabase = null;
  sessionService = null;
  workerAuthenticationService = null;
  ordersService = null;
  lookupPreviousDeliveryContact = null;
  ordersBoardService = null;
  syncHasRun = false;
  syncLastResult = null;
  syncHealthSnapshot = buildSyncHealth({ remoteConfigured: false }) as TuxSyncHealthSnapshot;
});

app.on('window-all-closed', () => {
  if (!startupInProgress && process.platform !== 'darwin') app.quit();
});
