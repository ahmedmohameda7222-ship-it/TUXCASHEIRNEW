import * as path from 'node:path';
import {
  WorkerMenuLayoutConflictError,
  type RemoteWorkerMenuLayout,
  type RemoteWorkerUiPreferences,
  type WorkerMenuLayoutRemoteGateway,
  type WorkerUiPreferencesRemoteGateway,
} from '@tux/application';
import {
  parseEntityId,
  parseWorkerMenuLayout,
  parseWorkerUiPreferences,
  type BusinessDayId,
  type OrderId,
  type CategoryAlignment,
  type Instant,
  type MenuCategoryId,
  type ProductId,
  type ProductOrderByCategory,
  type ShopId,
  type SystemAccentColor,
  type WorkerId,
} from '@tux/domain';
import type { OperationsDatabase } from '@tux/persistence';
import type { TuxCanonicalChange } from '@tux/platform-contracts';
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
  SupabaseDeviceSessionManager,
  type OutboxSyncSummary,
  type SupabaseDeviceSessionRecord,
} from '@tux/sync';
import { app, BrowserWindow } from 'electron';
import { desktopPublicConfig } from './desktopPublicConfig';
import { ElectronSafeStorageDeviceSessionStore } from './secureDeviceSessionStore';

interface DesktopWorkerPreferenceSessionManager {
  requiredSession(): Promise<SupabaseDeviceSessionRecord>;
  authorizationHeaders(): Promise<Readonly<Record<string, string>>>;
}

function projectOrigin(rawProjectUrl: string): string {
  const url = new URL(rawProjectUrl);
  if (url.protocol !== 'https:') throw new Error('Supabase project URL must use HTTPS.');
  return url.origin;
}

function parseRemoteWorkerUiPreferences(value: unknown): RemoteWorkerUiPreferences {
  const parsed = parseWorkerUiPreferences(
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? {
          shopId: (value as Record<string, unknown>)['shop_id'],
          workerId: (value as Record<string, unknown>)['worker_id'],
          categoryOrder: (value as Record<string, unknown>)['category_order'],
          categoryAlignment: (value as Record<string, unknown>)['category_alignment'],
          productOrder: (value as Record<string, unknown>)['product_order'],
          accentColor: (value as Record<string, unknown>)['accent_color'],
          serverVersion: (value as Record<string, unknown>)['server_version'],
          updatedAt: (value as Record<string, unknown>)['updated_at'],
          syncState: 'CLEAN',
        }
      : value,
  );
  return {
    shopId: parsed.shopId,
    workerId: parsed.workerId,
    categoryOrder: parsed.categoryOrder,
    categoryAlignment: parsed.categoryAlignment,
    productOrder: parsed.productOrder,
    accentColor: parsed.accentColor,
    serverVersion: parsed.serverVersion,
    updatedAt: parsed.updatedAt,
  };
}

function parseRemoteWorkerMenuLayout(value: unknown): RemoteWorkerMenuLayout {
  const parsed = parseWorkerMenuLayout(
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? {
          shopId: (value as Record<string, unknown>)['shop_id'],
          workerId: (value as Record<string, unknown>)['worker_id'],
          categoryOrder: (value as Record<string, unknown>)['category_order'],
          categoryAlignment: (value as Record<string, unknown>)['category_alignment'],
          productOrderByCategory: (value as Record<string, unknown>)['product_order_by_category'],
          layoutVersion: (value as Record<string, unknown>)['layout_version'],
          updatedAt: (value as Record<string, unknown>)['updated_at'],
          syncState: 'CLEAN',
        }
      : value,
  );
  return {
    shopId: parsed.shopId,
    workerId: parsed.workerId,
    categoryOrder: parsed.categoryOrder,
    categoryAlignment: parsed.categoryAlignment,
    productOrderByCategory: parsed.productOrderByCategory,
    layoutVersion: parsed.layoutVersion,
    updatedAt: parsed.updatedAt,
  };
}

function oneWorkerUiPreferenceRow(value: unknown): RemoteWorkerUiPreferences {
  if (Array.isArray(value)) {
    if (value.length !== 1) throw new TypeError('Worker preference response must contain one row.');
    return parseRemoteWorkerUiPreferences(value[0]);
  }
  return parseRemoteWorkerUiPreferences(value);
}

function oneWorkerMenuLayoutRow(value: unknown): RemoteWorkerMenuLayout {
  if (Array.isArray(value)) {
    if (value.length !== 1)
      throw new TypeError('Worker Menu Layout response must contain one row.');
    return parseRemoteWorkerMenuLayout(value[0]);
  }
  return parseRemoteWorkerMenuLayout(value);
}

abstract class DesktopWorkerScopedGateway {
  readonly projectUrl: string;
  readonly sessionManager: DesktopWorkerPreferenceSessionManager;
  readonly fetcher: typeof fetch;

  constructor(input: {
    readonly projectUrl: string;
    readonly sessionManager: DesktopWorkerPreferenceSessionManager;
    readonly fetcher?: typeof fetch;
  }) {
    this.projectUrl = projectOrigin(input.projectUrl);
    this.sessionManager = input.sessionManager;
    this.fetcher = input.fetcher ?? fetch;
  }

  async headersForShop(shopId: ShopId): Promise<Readonly<Record<string, string>>> {
    const session = await this.sessionManager.requiredSession();
    if (session.shopId !== shopId) {
      throw new Error('Device session belongs to a different shop.');
    }
    return this.sessionManager.authorizationHeaders();
  }
}

export class SupabaseDesktopWorkerMenuLayoutGateway
  extends DesktopWorkerScopedGateway
  implements WorkerMenuLayoutRemoteGateway
{
  async getWorkerMenuLayout(
    shopId: ShopId,
    workerId: WorkerId,
  ): Promise<RemoteWorkerMenuLayout | null> {
    const headers = await this.headersForShop(shopId);
    const target = new URL(`${this.projectUrl}/rest/v1/worker_menu_layouts`);
    target.searchParams.set('shop_id', `eq.${shopId}`);
    target.searchParams.set('worker_id', `eq.${workerId}`);
    target.searchParams.set(
      'select',
      'shop_id,worker_id,category_order,category_alignment,product_order_by_category,layout_version,updated_at',
    );
    target.searchParams.set('limit', '1');

    const response = await this.fetcher(target, {
      method: 'GET',
      headers: { ...headers, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Worker Menu Layout request failed with HTTP ${response.status}.`);
    }
    const payload: unknown = await response.json();
    if (Array.isArray(payload) && payload.length === 0) return null;
    return oneWorkerMenuLayoutRow(payload);
  }

  async putWorkerMenuLayout(input: {
    readonly shopId: ShopId;
    readonly workerId: WorkerId;
    readonly categoryOrder: readonly MenuCategoryId[];
    readonly categoryAlignment: CategoryAlignment;
    readonly productOrderByCategory: ProductOrderByCategory;
    readonly expectedLayoutVersion: number | null;
  }): Promise<RemoteWorkerMenuLayout> {
    const headers = await this.headersForShop(input.shopId);
    const response = await this.fetcher(
      `${this.projectUrl}/rest/v1/rpc/put_worker_menu_layout_v2`,
      {
        method: 'POST',
        headers: {
          ...headers,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          p_shop_id: input.shopId,
          p_worker_id: input.workerId,
          p_category_order: input.categoryOrder,
          p_category_alignment: input.categoryAlignment,
          p_product_order_by_category: input.productOrderByCategory,
          p_expected_layout_version: input.expectedLayoutVersion,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      if (detail.includes('TUX_WORKER_MENU_LAYOUT_VERSION_CONFLICT')) {
        throw new WorkerMenuLayoutConflictError();
      }
      throw new Error(`Worker Menu Layout update failed with HTTP ${response.status}.`);
    }
    return oneWorkerMenuLayoutRow(await response.json());
  }
}

export class SupabaseDesktopWorkerUiPreferencesGateway
  extends DesktopWorkerScopedGateway
  implements WorkerUiPreferencesRemoteGateway
{
  async getWorkerUiPreferences(
    shopId: ShopId,
    workerId: WorkerId,
  ): Promise<RemoteWorkerUiPreferences | null> {
    const headers = await this.headersForShop(shopId);
    const target = new URL(`${this.projectUrl}/rest/v1/worker_ui_preferences`);
    target.searchParams.set('shop_id', `eq.${shopId}`);
    target.searchParams.set('worker_id', `eq.${workerId}`);
    target.searchParams.set(
      'select',
      'shop_id,worker_id,category_order,category_alignment,product_order,accent_color,server_version,updated_at',
    );
    target.searchParams.set('limit', '1');

    const response = await this.fetcher(target, {
      method: 'GET',
      headers: { ...headers, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Worker preference request failed with HTTP ${response.status}.`);
    }

    const payload: unknown = await response.json();
    if (Array.isArray(payload) && payload.length === 0) return null;
    return oneWorkerUiPreferenceRow(payload);
  }

  async putWorkerUiPreferences(input: {
    readonly shopId: ShopId;
    readonly workerId: WorkerId;
    readonly categoryOrder: readonly MenuCategoryId[];
    readonly categoryAlignment: CategoryAlignment;
    readonly productOrder: readonly ProductId[];
    readonly accentColor: SystemAccentColor | null;
  }): Promise<RemoteWorkerUiPreferences> {
    const headers = await this.headersForShop(input.shopId);
    const response = await this.fetcher(
      `${this.projectUrl}/rest/v1/rpc/put_worker_ui_preferences`,
      {
        method: 'POST',
        headers: {
          ...headers,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          p_shop_id: input.shopId,
          p_worker_id: input.workerId,
          p_category_order: input.categoryOrder,
          p_category_alignment: input.categoryAlignment,
          p_product_order: input.productOrder,
          p_accent_color: input.accentColor,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      throw new Error(`Worker preference update failed with HTTP ${response.status}.`);
    }
    return oneWorkerUiPreferenceRow(await response.json());
  }
}

export function desktopDeviceSessionStore(): ElectronSafeStorageDeviceSessionStore {
  return new ElectronSafeStorageDeviceSessionStore(
    path.join(app.getPath('userData'), 'tux-device-session.bin'),
  );
}

function createSessionManager(): SupabaseDeviceSessionManager | null {
  const deployment = desktopPublicConfig(app.isPackaged);
  const projectUrl = deployment?.projectUrl;
  const publishableKey = deployment?.publishableKey;
  if (!projectUrl || !publishableKey) return null;
  return new SupabaseDeviceSessionManager({
    projectUrl,
    publishableKey,
    store: desktopDeviceSessionStore(),
  });
}

export async function ensureDesktopSupabaseDeviceSession(
  manager: SupabaseDeviceSessionManager,
): Promise<SupabaseDeviceSessionRecord> {
  const existing = await manager.currentSession();
  if (existing !== null) return existing;

  throw new Error('Sign in with a worker PIN to activate this device.');
}

export function createDesktopSupabaseDeviceSessionManager(): SupabaseDeviceSessionManager | null {
  return createSessionManager();
}

export interface DesktopAutomaticSyncHandle {
  flush(): Promise<string | null>;
  stop(): void;
}

const INVENTORY_SYNC_INTERVAL_MS = 15_000;

export function startDesktopAutomaticSync(input: {
  readonly database: OperationsDatabase;
  readonly now: () => Instant;
  readonly sessionManager?: SupabaseDeviceSessionManager;
  readonly refreshConfiguration?: () => Promise<void>;
  readonly onConfigured?: () => void;
  readonly onCanonicalChange?: (change: TuxCanonicalChange) => void;
  readonly onStart?: () => void;
  readonly onResult?: (result: OutboxSyncSummary | Error) => void;
}): DesktopAutomaticSyncHandle | null {
  const explicitEndpoint = app.isPackaged ? undefined : process.env['TUX_SYNC_ENDPOINT']?.trim();
  const supabaseUrl = desktopPublicConfig(app.isPackaged)?.projectUrl;
  const endpoint =
    explicitEndpoint && explicitEndpoint.length > 0
      ? explicitEndpoint
      : supabaseUrl && supabaseUrl.length > 0
        ? `${supabaseUrl.replace(/\/$/, '')}/functions/v1/operations-sync`
        : null;
  if (endpoint === null) return null;

  const sessionManager = input.sessionManager ?? createSessionManager();
  if (sessionManager === null) return null;

  let enrollmentInFlight: Promise<Readonly<Record<string, string>>> | null = null;
  const headerProvider = async () => {
    enrollmentInFlight ??= ensureDesktopSupabaseDeviceSession(sessionManager)
      .then(() => sessionManager.authorizationHeaders())
      .finally(() => {
        enrollmentInFlight = null;
      });
    return enrollmentInFlight;
  };

  const transport = new HttpOutboxTransport({
    endpoint,
    headerProvider,
    onDependencyMissing: async (_event, missingDayId) => {
      const businessDayId = parseEntityId<BusinessDayId>(missingDayId);
      await input.database.transaction((transaction) =>
        transaction.outbox.recoverMissingBusinessDayStart(businessDayId),
      );
    },
    onOrderDependencyMissing: async (_event, missingOrderId) => {
      const orderId = parseEntityId<OrderId>(missingOrderId);
      await input.database.transaction((transaction) =>
        transaction.outbox.recoverMissingOrderPlacement(orderId),
      );
    },
  });
  const service = new OutboxSyncService(input.database, transport, { now: input.now });
  let lifecycleIssue: OrderLifecycleConflictError | null = null;
  const scheduler = new AutomaticOutboxScheduler(service, {
    readDueLocalWorkKey: () => readDueOutboxWorkKey(input.database, input.now()),
    ...(input.onStart === undefined ? {} : { onStart: input.onStart }),
    onResult: (result) => input.onResult?.(lifecycleIssue ?? result),
  });

  let scopedProbe: ReturnType<typeof createOperationsRevisionProbe> | null = null;
  let hints: ReturnType<typeof startPrivateRealtimeHints> | null = null;
  let startingHints = false,
    stopped = false,
    hintsPaused = false;
  const visible = () =>
    !stopped &&
    BrowserWindow.getAllWindows().some(
      (window) => !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
    );
  const refreshHints = async () => {
    if (!visible()) {
      if (!hintsPaused) hints?.pause();
      hintsPaused = true;
      return;
    }
    if (hints) {
      if (hintsPaused) hints.wake();
      hintsPaused = false;
      return;
    }
    if (startingHints || !scopedProbe || !supabaseUrl) return;
    startingHints = true;
    try {
      const session = await ensureDesktopSupabaseDeviceSession(sessionManager);
      if (!visible()) return;
      hintsPaused = false;
      hints = startPrivateRealtimeHints({
        shopId: session.shopId,
        namespace: 'operations',
        expectedOrigin: projectOrigin(supabaseUrl),
        available: visible,
        readLease: async (signal) => {
          const current = await ensureDesktopSupabaseDeviceSession(sessionManager);
          if (current.shopId !== session.shopId || current.deviceId !== session.deviceId)
            throw new Error('Operations device identity changed.');
          return readOperationsRealtimeLease(
            endpoint,
            signal,
            sessionManager.authorizationHeadersFor(current),
          );
        },
        onHint: () => void scopedProbe?.wake(),
        onReconnect: () => void scopedProbe?.wake(),
      });
    } catch {
      /* polling remains authoritative */
    } finally {
      startingHints = false;
    }
  };
  const refreshOnFocus = () => {
    void refreshHints();
    void scopedProbe?.tick(true);
  };
  let inventoryTimer: ReturnType<typeof setInterval> | null = null;
  let lifecycleTimer: ReturnType<typeof setInterval> | null = null;
  let inventoryRunning = false;
  let lifecycleRunning = false;
  if (supabaseUrl && supabaseUrl.length > 0) {
    const inventoryEndpoint = `${supabaseUrl.replace(/\/$/, '')}/functions/v1/operations-inventory`;
    const convergence = new InventoryConvergenceService(
      input.database,
      new HttpInventoryFeedTransport({
        endpoint: inventoryEndpoint,
        headerProvider,
      }),
    );
    const synchronizeInventory = async (): Promise<void> => {
      if (inventoryRunning) return;
      inventoryRunning = true;
      try {
        const session = await ensureDesktopSupabaseDeviceSession(sessionManager);
        await convergence.syncShop(session.shopId);
        input.onCanonicalChange?.({ shopId: session.shopId, kind: 'INVENTORY' });
      } catch (cause) {
        console.warn(
          'TUX canonical inventory feed is unavailable; using the last known-good local projection.',
          cause,
        );
        if (input.refreshConfiguration) throw cause;
      } finally {
        inventoryRunning = false;
      }
    };
    const lifecycleEndpoint = `${supabaseUrl.replace(/\/$/, '')}/functions/v1/operations-order-lifecycle`;
    const lifecycleConvergence = new OrderLifecycleConvergenceService(
      input.database,
      new HttpOrderLifecycleFeedTransport({
        endpoint: lifecycleEndpoint,
        headerProvider,
      }),
    );
    const synchronizeLifecycle = async (): Promise<void> => {
      if (lifecycleRunning) return;
      lifecycleRunning = true;
      try {
        const session = await ensureDesktopSupabaseDeviceSession(sessionManager);
        const applied = await lifecycleConvergence.syncShop(session.shopId);
        if (applied > 0) input.onCanonicalChange?.({ shopId: session.shopId, kind: 'ORDERS' });
        lifecycleIssue = null;
      } catch (cause) {
        if (cause instanceof OrderLifecycleConflictError) {
          lifecycleIssue = cause;
          input.onResult?.(cause);
        }
        console.warn(
          'TUX canonical order lifecycle feed is unavailable; using the last known-good local projection.',
          cause,
        );
        if (input.refreshConfiguration) throw cause;
      } finally {
        lifecycleRunning = false;
      }
    };

    if (input.refreshConfiguration) {
      let expectedShop: ShopId | null = null;
      scopedProbe = createOperationsRevisionProbe({
        isVisible: visible,
        read: async () => {
          const session = await ensureDesktopSupabaseDeviceSession(sessionManager);
          if (expectedShop !== null && expectedShop !== session.shopId) {
            expectedShop = session.shopId;
            throw new Error('Operations shop identity changed.');
          }
          expectedShop = session.shopId;
          return readOperationsRevisions(
            endpoint,
            session.shopId,
            sessionManager.authorizationHeadersFor(session),
          );
        },
        refresh: async (scopes) => {
          const session = await ensureDesktopSupabaseDeviceSession(sessionManager);
          if (expectedShop !== null && session.shopId !== expectedShop)
            throw new Error('Operations shop identity changed.');
          const shopId = session.shopId;
          const jobs: Promise<void>[] = [];
          if (scopes.includes('configuration') || scopes.includes('staff'))
            jobs.push(input.refreshConfiguration!());
          if (scopes.includes('inventory') || scopes.includes('purchasing'))
            jobs.push(synchronizeInventory());
          if (scopes.includes('orders'))
            jobs.push(
              synchronizeLifecycle().then(() =>
                input.onCanonicalChange?.({ shopId, kind: 'ONLINE_ORDERS' }),
              ),
            );
          if (scopes.includes('whatsapp')) input.onCanonicalChange?.({ shopId, kind: 'WHATSAPP' });
          if (scopes.includes('purchasing'))
            input.onCanonicalChange?.({ shopId, kind: 'PURCHASING' });
          const outcomes = await Promise.allSettled(jobs);
          if (outcomes.some((result) => result.status === 'rejected'))
            throw new Error('Scoped refresh incomplete.');
        },
      });
      app.on('browser-window-focus', refreshOnFocus);
      void scopedProbe.tick();
      void refreshHints();
      inventoryTimer = setInterval(() => {
        void scopedProbe?.tick();
        void refreshHints();
      }, 5000);
    } else {
      void synchronizeInventory();
      void synchronizeLifecycle();
      inventoryTimer = setInterval(() => void synchronizeInventory(), INVENTORY_SYNC_INTERVAL_MS);
      lifecycleTimer = setInterval(() => void synchronizeLifecycle(), INVENTORY_SYNC_INTERVAL_MS);
    }
  }

  input.onConfigured?.();
  scheduler.start();
  return {
    async flush(): Promise<string | null> {
      let issue: string | null = null;
      for (let batch = 0; batch < 4; batch++) {
        const result = await service.syncOnce(50);
        input.onResult?.(result);
        issue = result.lastError;
        if (result.failed > 0 || result.delivered < 50) break;
      }
      return issue;
    },
    stop(): void {
      stopped = true;
      hints?.stop();
      scheduler.stop();
      scopedProbe?.stop();
      if (scopedProbe) app.removeListener('browser-window-focus', refreshOnFocus);
      if (inventoryTimer !== null) clearInterval(inventoryTimer);
      if (lifecycleTimer !== null) clearInterval(lifecycleTimer);
      inventoryTimer = null;
      lifecycleTimer = null;
    },
  };
}
