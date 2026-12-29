/// <reference types="vite/client" />
import type {
  AuthoritativeWorkerAuthenticationResult,
  InboundConfigurationProvider,
  RemoteWorkerMenuLayout,
  RemoteWorkerUiPreferences,
  WorkerMenuLayoutRemoteGateway,
  WorkerUiPreferencesRemoteGateway,
} from '@tux/application';
import {
  WorkerMenuLayoutConflictError,
  parseCanonicalDayState,
  fetchCanonicalResponse,
  type CanonicalBusinessDayRecoveryState,
} from '@tux/application';
import {
  parseEntityId,
  parseWorkerMenuLayout,
  parseWorkerUiPreferences,
  type BusinessDayId,
  type CategoryAlignment,
  type MenuCategoryId,
  type ProductId,
  type ProductOrderByCategory,
  type Shop,
  type ShopId,
  type SystemAccentColor,
  type Worker,
  type WorkerId,
  type WorkerSessionId,
} from '@tux/domain';

const DEVICE_ID_STORAGE_KEY = 'tux.operations.device-id.v2';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface BrowserRemoteSession {
  readonly shopId: ShopId;
  readonly deviceId: string;
}

export interface BrowserBootstrapResult extends BrowserRemoteSession {
  readonly shop: Shop;
  readonly worker: Worker;
}

export class WorkerSessionLeaseLostError extends Error {
  constructor() {
    super('The canonical worker session is no longer active. Sign in again.');
    this.name = 'WorkerSessionLeaseLostError';
  }
}

export class DeviceSessionScopeChangedError extends Error {
  constructor() {
    super('Device session scope changed during verification.');
    this.name = 'DeviceSessionScopeChangedError';
  }
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${label} is required.`);
  }
  return value.trim();
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

async function jsonObject(response: Response, label: string): Promise<Record<string, unknown>> {
  return object(await response.json(), `${label} response`);
}

function parseSession(value: Record<string, unknown>): BrowserRemoteSession {
  return {
    shopId: parseEntityId<ShopId>(requiredString(value['shopId'], 'Remote session shopId')),
    deviceId: requiredString(value['deviceId'], 'Remote session deviceId'),
  };
}

function parseWorker(value: Record<string, unknown>, label: string): Worker {
  const workerSource = object(value['worker'], `${label} worker`);
  if (workerSource['active'] !== true) throw new TypeError(`${label} worker is not active.`);
  return {
    id: parseEntityId<WorkerId>(requiredString(workerSource['id'], `${label} worker id`)),
    shopId: parseEntityId<ShopId>(requiredString(workerSource['shopId'], `${label} worker shopId`)),
    displayName: requiredString(workerSource['displayName'], `${label} worker name`),
    pinHash: requiredString(workerSource['pinHash'], `${label} worker PIN hash`),
    active: true,
  };
}

function parseBootstrap(value: Record<string, unknown>): BrowserBootstrapResult {
  const session = parseSession(value);
  const shopSource = object(value['shop'], 'Bootstrap shop');
  const worker = parseWorker(value, 'Bootstrap');
  const shopId = parseEntityId<ShopId>(requiredString(shopSource['id'], 'Bootstrap shop id'));
  if (shopId !== session.shopId || shopSource['active'] !== true) {
    throw new TypeError('Bootstrap shop identity is invalid.');
  }
  if (worker.shopId !== session.shopId) {
    throw new TypeError('Bootstrap worker identity is invalid.');
  }

  return {
    ...session,
    shop: {
      id: shopId,
      name: requiredString(shopSource['name'], 'Bootstrap shop name'),
      active: true,
    },
    worker,
  };
}

function parseRemoteWorkerUiPreferences(value: Record<string, unknown>): RemoteWorkerUiPreferences {
  const parsed = parseWorkerUiPreferences({ ...value, syncState: 'CLEAN' });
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

function parseRemoteWorkerMenuLayout(value: Record<string, unknown>): RemoteWorkerMenuLayout {
  const parsed = parseWorkerMenuLayout({ ...value, syncState: 'CLEAN' });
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

function isLoopbackHost(): boolean {
  // Only the isolated Playwright build may exercise a mocked local BFF.
  // Normal development and production builds retain the localhost safety fence.
  if (import.meta.env.MODE === 'e2e-operations') return false;
  return window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
}

function rememberBrowserDeviceId(deviceId: string): void {
  if (!UUID_PATTERN.test(deviceId)) throw new TypeError('Invalid remote device identity.');
  try {
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
  } catch {
    // The verified session remains authoritative if local browser storage is unavailable.
  }
}

function storedBrowserDeviceId(): string | null {
  try {
    const stored = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() ?? '';
    return UUID_PATTERN.test(stored) ? stored : null;
  } catch {
    return null;
  }
}

function browserDeviceId(): string {
  // The key belongs to this installation, not a branch. Previously scoped
  // identities are recovered only from a verified server session, never guessed.
  try {
    const stored = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() ?? '';
    if (UUID_PATTERN.test(stored)) return stored;
  } catch {
    /* Optional browser cache. */
  }
  const created = crypto.randomUUID();
  rememberBrowserDeviceId(created);
  return created;
}

export class VercelBrowserRemoteGateway
  implements
    InboundConfigurationProvider,
    WorkerUiPreferencesRemoteGateway,
    WorkerMenuLayoutRemoteGateway
{
  async touchWorkerSession(
    businessDayId: BusinessDayId,
    workerSessionId: WorkerSessionId,
  ): Promise<void> {
    const response = await fetch('/api/operations-session-exit', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'HEARTBEAT', businessDayId, workerSessionId }),
    });
    if (response.status === 409) throw new WorkerSessionLeaseLostError();
    if (!response.ok)
      throw new Error(`Worker session heartbeat failed with HTTP ${response.status}.`);
  }

  async prepareWorkerExit(
    businessDayId: BusinessDayId,
    workerSessionId: WorkerSessionId,
  ): Promise<'SIGNED_OUT' | 'END_DAY_REQUIRED'> {
    const response = await fetch('/api/operations-session-exit', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ action: 'PREPARE_EXIT', businessDayId, workerSessionId }),
    });
    if (!response.ok) {
      throw new Error(`Worker session exit check failed with HTTP ${response.status}.`);
    }
    const body = await jsonObject(response, 'Worker session exit');
    const decision = body['decision'];
    if (decision !== 'SIGNED_OUT' && decision !== 'END_DAY_REQUIRED') {
      throw new TypeError('Worker session exit decision is invalid.');
    }
    return decision;
  }

  #deviceVerificationGeneration = 0;
  #deviceVerificationTransitions = 0;
  #deviceVerificationReads = new Map<string, Promise<BrowserRemoteSession | null>>();

  get deviceVerificationGeneration(): number {
    return this.#deviceVerificationGeneration;
  }

  invalidateDeviceSessionVerification(): void {
    this.#deviceVerificationGeneration++;
    this.#deviceVerificationReads.clear();
  }

  beginDeviceSessionTransition(): () => void {
    this.#deviceVerificationTransitions++;
    this.invalidateDeviceSessionVerification();
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      this.#deviceVerificationTransitions--;
      this.invalidateDeviceSessionVerification();
    };
  }

  async currentSession(scope?: string): Promise<BrowserRemoteSession | null> {
    if (isLoopbackHost()) return null;
    const generation = this.#deviceVerificationGeneration;
    const device = storedBrowserDeviceId();
    const key =
      scope !== undefined && device !== null && this.#deviceVerificationTransitions === 0
        ? JSON.stringify([device, generation, scope])
        : null;
    const inFlight = key === null ? undefined : this.#deviceVerificationReads.get(key);
    if (inFlight !== undefined) return inFlight;
    const read = this.#readCurrentSession(generation, device);
    if (key !== null) this.#deviceVerificationReads.set(key, read);
    try {
      return await read;
    } finally {
      if (key !== null && this.#deviceVerificationReads.get(key) === read)
        this.#deviceVerificationReads.delete(key);
    }
  }

  async #readCurrentSession(
    generation: number,
    device: string | null,
  ): Promise<BrowserRemoteSession | null> {
    const assertScopeUnchanged = () => {
      if (generation !== this.#deviceVerificationGeneration || storedBrowserDeviceId() !== device)
        throw new DeviceSessionScopeChangedError();
    };
    let response: Response;
    try {
      response = await fetch('/api/device-session', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
    } catch {
      assertScopeUnchanged();
      throw new Error('Device session could not be checked while offline.');
    }
    assertScopeUnchanged();
    if (response.status === 404 || response.status === 401) return null;
    if (response.status === 503)
      throw new Error('Device session service is temporarily unavailable.');
    if (!response.ok)
      throw new Error(`Device session request failed with HTTP ${response.status}.`);
    const session = parseSession(await jsonObject(response, 'Device session'));
    assertScopeUnchanged();
    rememberBrowserDeviceId(session.deviceId);
    return session;
  }

  async readCanonicalOpenBusinessDay(
    shopId: ShopId,
    localDayId: BusinessDayId | null = null,
  ): Promise<CanonicalBusinessDayRecoveryState> {
    if (isLoopbackHost()) {
      throw new Error('Canonical Business Day authority is unavailable on localhost.');
    }
    const path =
      localDayId === null
        ? '/api/operations-sync?snapshot=1'
        : `/api/operations-sync?snapshot=1&localDayId=${encodeURIComponent(localDayId)}`;
    const response = await fetchCanonicalResponse(() =>
      fetch(path, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      }),
    );
    return parseCanonicalDayState(await jsonObject(response, 'Canonical Business Day'), shopId);
  }

  async bootstrap(pin: string): Promise<BrowserBootstrapResult> {
    if (isLoopbackHost()) throw new Error('Remote worker sign-in is unavailable on localhost.');
    const deviceId = browserDeviceId();
    const response = await fetch('/api/device-bootstrap', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        pin: requiredString(pin, 'Worker PIN'),
        deviceId,
        deviceLabel: 'TUX Operations Web',
      }),
    });
    if (!response.ok) {
      if (response.status === 401) throw new Error('Invalid PIN.');
      if (response.status === 429) {
        throw new Error('Too many PIN attempts. Wait a few minutes and try again.');
      }
      if (response.status === 409) {
        throw new Error('This PIN is already assigned to another worker in this shop.');
      }
      throw new Error('Sign-in is temporarily unavailable. Try again shortly.');
    }
    const result = parseBootstrap(await jsonObject(response, 'Worker sign-in'));
    if (result.deviceId !== deviceId)
      throw new TypeError('Bootstrap device identity does not match.');
    rememberBrowserDeviceId(result.deviceId);
    return result;
  }

  async authenticateWorker(pin: string): Promise<AuthoritativeWorkerAuthenticationResult> {
    const normalizedPin = pin.trim();
    if (!/^\d{4,12}$/.test(normalizedPin)) {
      return { status: 'INVALID_REQUEST', message: 'Enter a valid worker PIN.' };
    }
    if (isLoopbackHost()) {
      return {
        status: 'UNAVAILABLE',
        message: 'Worker authentication backend is unavailable.',
      };
    }

    let response: Response;
    try {
      response = await fetch('/api/worker-auth', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ pin: normalizedPin }),
      });
    } catch {
      return {
        status: 'UNAVAILABLE',
        message: 'Worker authentication backend is unavailable.',
      };
    }

    let body: Record<string, unknown>;
    try {
      body = await jsonObject(response, 'Worker authentication');
    } catch {
      return {
        status: 'INVALID_RESPONSE',
        message: 'Worker authentication returned an invalid response.',
      };
    }

    if (response.ok) {
      try {
        return { status: 'AUTHENTICATED', worker: parseWorker(body, 'Worker authentication') };
      } catch {
        return {
          status: 'INVALID_RESPONSE',
          message: 'Worker authentication returned an invalid response.',
        };
      }
    }

    const remoteError = typeof body['error'] === 'string' ? body['error'] : '';
    if (
      response.status === 503 &&
      (remoteError === 'remote_backend_unavailable' || remoteError === 'device_session_unavailable')
    ) {
      return {
        status: 'UNAVAILABLE',
        message: 'Worker authentication backend is unavailable.',
      };
    }
    if (response.status === 400) {
      return { status: 'INVALID_REQUEST', message: 'Worker authentication request was rejected.' };
    }
    if (response.status === 401 && remoteError === 'invalid_pin') {
      return { status: 'REJECTED', message: 'Invalid PIN.' };
    }
    if (response.status === 401 && remoteError === 'device_authentication_required') {
      return {
        status: 'DEVICE_SESSION_MISSING',
        message: 'Sign in again to restore the device session.',
      };
    }
    if (
      (response.status === 401 &&
        (remoteError === 'device_session_invalid' || remoteError === 'invalid_access_token')) ||
      (response.status === 403 && remoteError === 'device_not_authorized')
    ) {
      return {
        status: 'DEVICE_SESSION_INVALID',
        message: 'This device session is not authorized for worker authentication.',
      };
    }
    if (response.status === 429) {
      return { status: 'THROTTLED', message: 'Too many PIN attempts. Try again later.' };
    }
    if (
      response.status === 502 &&
      (remoteError === 'invalid_remote_response' || remoteError === 'device_session_protocol_error')
    ) {
      return {
        status: 'INVALID_RESPONSE',
        message: 'Worker authentication returned an invalid response.',
      };
    }
    if (response.status >= 500) {
      return { status: 'SERVER_ERROR', message: 'Worker authentication failed on the server.' };
    }
    return {
      status: 'INVALID_RESPONSE',
      message: `Worker authentication returned HTTP ${response.status}.`,
    };
  }

  async discoverVersion(shopId: ShopId): Promise<number | null> {
    const url = new URL('/api/operations-config', window.location.origin);
    url.searchParams.set('shopId', shopId);
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Remote configuration request failed with HTTP ${response.status}.`);
    }
    const body = await jsonObject(response, 'Remote configuration');
    const version = body['version'];
    if (version === null) return null;
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version <= 0) {
      throw new TypeError('Remote configuration version is invalid.');
    }
    return version;
  }

  async fetchCompleteConfiguration(shopId: ShopId, version: number): Promise<unknown> {
    const url = new URL('/api/operations-config', window.location.origin);
    url.searchParams.set('shopId', shopId);
    url.searchParams.set('version', String(version));
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Remote configuration request failed with HTTP ${response.status}.`);
    }
    const body = await jsonObject(response, 'Remote configuration');
    if (body['version'] !== version) {
      throw new TypeError('Remote configuration version mismatch.');
    }
    return body['bundle'];
  }

  async getWorkerMenuLayout(
    shopId: ShopId,
    workerId: WorkerId,
  ): Promise<RemoteWorkerMenuLayout | null> {
    if (isLoopbackHost()) return null;
    const url = new URL('/api/worker-menu-layout', window.location.origin);
    url.searchParams.set('shopId', shopId);
    url.searchParams.set('workerId', workerId);
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Worker Menu Layout request failed with HTTP ${response.status}.`);
    }
    return parseRemoteWorkerMenuLayout(await jsonObject(response, 'Worker Menu Layout'));
  }

  async putWorkerMenuLayout(input: {
    readonly shopId: ShopId;
    readonly workerId: WorkerId;
    readonly categoryOrder: readonly MenuCategoryId[];
    readonly categoryAlignment: CategoryAlignment;
    readonly productOrderByCategory: ProductOrderByCategory;
    readonly expectedLayoutVersion: number | null;
  }): Promise<RemoteWorkerMenuLayout> {
    if (isLoopbackHost())
      throw new Error('Remote Worker Menu Layout sync is unavailable on localhost.');
    const response = await fetch('/api/worker-menu-layout', {
      method: 'PUT',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(input),
    });
    if (response.status === 409) throw new WorkerMenuLayoutConflictError();
    if (!response.ok) {
      throw new Error(`Worker Menu Layout update failed with HTTP ${response.status}.`);
    }
    return parseRemoteWorkerMenuLayout(await jsonObject(response, 'Worker Menu Layout update'));
  }

  async getWorkerUiPreferences(
    shopId: ShopId,
    workerId: WorkerId,
  ): Promise<RemoteWorkerUiPreferences | null> {
    const url = new URL('/api/worker-ui-preferences', window.location.origin);
    url.searchParams.set('shopId', shopId);
    url.searchParams.set('workerId', workerId);
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Worker preference request failed with HTTP ${response.status}.`);
    }
    return parseRemoteWorkerUiPreferences(await jsonObject(response, 'Worker preference'));
  }

  async putWorkerUiPreferences(input: {
    readonly shopId: ShopId;
    readonly workerId: WorkerId;
    readonly categoryOrder: readonly MenuCategoryId[];
    readonly categoryAlignment: CategoryAlignment;
    readonly productOrder: readonly ProductId[];
    readonly accentColor: SystemAccentColor | null;
  }): Promise<RemoteWorkerUiPreferences> {
    const response = await fetch('/api/worker-ui-preferences', {
      method: 'PUT',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(`Worker preference update failed with HTTP ${response.status}.`);
    }
    return parseRemoteWorkerUiPreferences(await jsonObject(response, 'Worker preference update'));
  }
}
