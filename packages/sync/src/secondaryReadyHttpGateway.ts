// Dormant browser transport: online-only, no local business mutation fallback.
// A presence proof remains in memory, bound to the enrolled device session.
import {
  parseEntityId,
  parseOrderDraft,
  parseOperationsConfigurationBundle,
  parseRequestedOnlinePaymentIntent,
  type OrderDraft,
  type ShopId,
} from '@tux/domain';
import {
  closeStatus,
  closePreview,
  closeCounts,
  closeDigest,
  closeInteger,
  closedOutcome,
  type CloseCount,
} from './multideviceCloseContract';
import type { SupabaseDeviceSessionRecord } from './supabaseDeviceSession';
interface CommonInput {
  readonly shopId: ShopId;
  readonly deviceId: string;
  readonly dayId: string;
  readonly fetcher?: typeof fetch;
}
type Input = CommonInput &
  (
    | { readonly sameOrigin: true }
    | {
        readonly projectUrl: string;
        readonly sessionManager: {
          requiredSession(): Promise<SupabaseDeviceSessionRecord>;
          authorizationHeadersFor(
            session: SupabaseDeviceSessionRecord,
          ): Readonly<Record<string, string>>;
        };
      }
  );
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid secondary Ready response.');
  return value as Record<string, unknown>;
}
function uuid(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid secondary Ready identity.');
  return parseEntityId(value);
}
function commandStatus(value: unknown, commandId: string) {
  const status = record(value);
  if (
    status['commandId'] !== commandId ||
    !['QUEUED', 'CLAIMED', 'ACKNOWLEDGED', 'REJECTED'].includes(String(status['state']))
  )
    throw new Error('Invalid secondary command status.');
  return {
    commandId,
    state: status['state'] as 'QUEUED' | 'CLAIMED' | 'ACKNOWLEDGED' | 'REJECTED',
    reason: typeof status['reason'] === 'string' ? status['reason'] : null,
  };
}
export class SecondaryReadyHttpGateway {
  readonly #input: Input;
  readonly #endpoint: string;
  readonly #fetcher: typeof fetch;
  #presence: { presenceId: string; proof: string } | null = null;
  #signedIn = false;
  constructor(input: Input) {
    if ('sameOrigin' in input) {
      this.#endpoint = '/api/operations-multidevice-secondary';
    } else {
      const url = new URL(input.projectUrl);
      if (url.protocol !== 'https:' || url.username !== '' || url.password !== '')
        throw new Error('Secondary Ready requires a secure project origin.');
      this.#endpoint = url.origin + '/functions/v1/operations-multidevice-secondary';
    }
    uuid(input.deviceId);
    uuid(input.dayId);
    this.#input = { ...input };
    this.#fetcher = input.fetcher ?? globalThis.fetch.bind(globalThis);
  }
  async #request(action: string, body: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
    const presence = this.#presence;
    if (presence === null) throw new Error('Secondary presence required.');
    let headers: Readonly<Record<string, string>> = {};
    if (!('sameOrigin' in this.#input)) {
      const session = await this.#input.sessionManager.requiredSession();
      if (session.shopId !== this.#input.shopId || session.deviceId !== this.#input.deviceId)
        throw new Error('Secondary Ready device/session scope mismatch.');
      headers = this.#input.sessionManager.authorizationHeadersFor(session);
    }
    const result = await this.#fetcher(this.#endpoint, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ action, dayId: this.#input.dayId, ...presence, ...body }),
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok)
      throw new Error(
        `Secondary Ready gateway failed HTTP ${result.status}. No independent local write was made.`,
      );
    return result.json();
  }
  async login(pin: string) {
    if (this.#signedIn) throw new Error('Disconnect active presence before changing worker.');
    if (!/^\d{4,12}$/.test(pin)) throw new Error('Enter a valid worker PIN.');
    this.#presence ??= {
      presenceId: crypto.randomUUID(),
      proof: Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
        x.toString(16).padStart(2, '0'),
      ).join(''),
    };
    // Network uncertainty retains exact request identity. A new gateway/page
    // may create a new presence but the server reuses the same attendance.
    const result = record(await this.#request('LOGIN_READY', { pin }));
    if (result['presenceId'] !== this.#presence.presenceId)
      throw new Error('Secondary presence reply mismatch.');
    const workerSessionId = uuid(result['workerSessionId']);
    const expiresAt = result['expiresAt'];
    if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)))
      throw new Error('Invalid secondary presence expiry.');
    this.#signedIn = true;
    return { workerSessionId, expiresAt };
  }
  #requireSignIn() {
    if (!this.#signedIn) throw new Error('Verified worker presence is required.');
  }
  async submitReady(input: {
    readonly commandId: string;
    readonly orderId: string;
    readonly revision: number;
  }) {
    this.#requireSignIn();
    const { commandId, orderId, revision } = input;
    uuid(commandId);
    uuid(orderId);
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Invalid order revision.');
    return commandStatus(
      await this.#request('SUBMIT_READY', { commandId, orderId, revision }),
      commandId,
    );
  }
  async submitDone(input: {
    readonly commandId: string;
    readonly orderId: string;
    readonly revision: number;
    readonly configurationVersion: number;
  }) {
    this.#requireSignIn();
    const { commandId, orderId, revision, configurationVersion } = input;
    uuid(commandId);
    uuid(orderId);
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      !Number.isSafeInteger(configurationVersion) ||
      configurationVersion < 1
    )
      throw new Error('Invalid collection authority.');
    return commandStatus(
      await this.#request('SUBMIT_DONE', { commandId, orderId, revision, configurationVersion }),
      commandId,
    );
  }
  async readCollection(orderId: string) {
    this.#requireSignIn();
    uuid(orderId);
    const result = record(await this.#request('READ_COLLECTION', { orderId })),
      revision = result['revision'],
      configurationVersion = result['configurationVersion'],
      eligible = result['eligible'],
      status = result['status'];
    if (
      result['id'] !== orderId ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      typeof configurationVersion !== 'number' ||
      !Number.isSafeInteger(configurationVersion) ||
      configurationVersion < 1 ||
      typeof eligible !== 'boolean' ||
      !['ACTIVE', 'DONE', 'CANCELLED', 'RETURNED'].includes(String(status))
    )
      throw new Error('Invalid canonical collection projection.');
    const tender = parseRequestedOnlinePaymentIntent({
      requestedTotalMinor: result['requestedTotalMinor'],
      paymentPreference: result['paymentPreference'],
      paymentAllocations: result['paymentAllocations'],
    });
    return {
      id: orderId,
      revision,
      configurationVersion,
      eligible,
      status: status as 'ACTIVE' | 'DONE' | 'CANCELLED' | 'RETURNED',
      ...tender,
    };
  }
  async status(commandId: string) {
    this.#requireSignIn();
    uuid(commandId);
    return commandStatus(await this.#request('STATUS_READY', { commandId }), commandId);
  }
  async readReady(orderId: string) {
    this.#requireSignIn();
    uuid(orderId);
    const result = record(await this.#request('READ_READY', { orderId })),
      revision = result['revision'],
      readyForPickup = result['readyForPickup'],
      status = result['status'];
    if (
      result['id'] !== orderId ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      typeof readyForPickup !== 'boolean' ||
      !['ACTIVE', 'DONE', 'CANCELLED', 'RETURNED'].includes(String(status))
    )
      throw new Error('Invalid canonical Ready projection.');
    return {
      id: orderId,
      revision,
      status: status as 'ACTIVE' | 'DONE' | 'CANCELLED' | 'RETURNED',
      readyForPickup,
    };
  }
  async readManagedPickups(after: string | null = null) {
    this.#requireSignIn();
    if (after !== null) uuid(after);
    const value = record(await this.#request('READ_MANAGED_PICKUPS', { after }));
    if (
      value['businessDayId'] !== this.#input.dayId ||
      !Array.isArray(value['orders']) ||
      value['orders'].length > 100
    )
      throw new Error('Managed pickup board scope mismatch.');
    const configurationVersion = value['configurationVersion'],
      activeOrderCount = value['activeOrderCount'];
    if (
      typeof configurationVersion !== 'number' ||
      !Number.isSafeInteger(configurationVersion) ||
      configurationVersion < 1 ||
      typeof activeOrderCount !== 'number' ||
      !Number.isSafeInteger(activeOrderCount) ||
      activeOrderCount < 0
    )
      throw new Error('Invalid managed board counters.');
    const orders = value['orders'].map((item) => {
      const x = record(item),
        revision = x['revision'],
        totalMinor = x['totalMinor'],
        ready = x['readyForPickup'],
        eligible = x['eligible'],
        onlineOrderNumber = x['onlineOrderNumber'],
        source = x['source'] ?? 'ONLINE',
        posOrderNumber = x['posOrderNumber'] ?? null;
      if (
        typeof revision !== 'number' ||
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        typeof totalMinor !== 'number' ||
        !Number.isSafeInteger(totalMinor) ||
        totalMinor < 0 ||
        typeof ready !== 'boolean' ||
        typeof eligible !== 'boolean' ||
        !['ONLINE', 'POS'].includes(String(source)) ||
        (source === 'POS'
          ? typeof posOrderNumber !== 'number' ||
            !Number.isSafeInteger(posOrderNumber) ||
            posOrderNumber < 1 ||
            onlineOrderNumber !== null
          : posOrderNumber !== null) ||
        (onlineOrderNumber !== null &&
          (typeof onlineOrderNumber !== 'string' || !/^ON-[1-9][0-9]*$/.test(onlineOrderNumber)))
      )
        throw new Error('Invalid managed pickup projection.');
      return {
        id: uuid(x['id']),
        revision,
        totalMinor,
        readyForPickup: ready,
        eligible,
        onlineOrderNumber,
        source: source as 'ONLINE' | 'POS',
        posOrderNumber: posOrderNumber as number | null,
      };
    });
    const nextCursor = value['nextCursor'] === null ? null : uuid(value['nextCursor']);
    return { configurationVersion, activeOrderCount, orders, nextCursor };
  }
  async registerPosDraft(draftId: string) {
    this.#requireSignIn();
    uuid(draftId);
    const value = await this.#request('REGISTER_POS_DRAFT', { draftId });
    if (value !== 'OPEN' && value !== 'RESOLVED') throw Error('POS draft not registered.');
    return value;
  }
  async resolvePosDraft(draftId: string) {
    this.#requireSignIn();
    uuid(draftId);
    const value = await this.#request('RESOLVE_POS_DRAFT', { draftId });
    if (value !== 'RESOLVED') throw Error('POS draft resolution not confirmed.');
  }
  async readPosConfiguration(configurationVersion: number) {
    this.#requireSignIn();
    closeInteger(configurationVersion, 1, 2147483647);
    const bundle = parseOperationsConfigurationBundle(
      await this.#request('READ_POS_CONFIGURATION', { configurationVersion }),
      this.#input.shopId,
    );
    if (bundle.snapshot.version !== configurationVersion)
      throw Error('Managed POS configuration version mismatch.');
    return bundle;
  }
  async submitPos(commandId: string, configurationVersion: number, draft: OrderDraft) {
    this.#requireSignIn();
    uuid(commandId);
    closeInteger(configurationVersion, 1, 2147483647);
    const validated = parseOrderDraft(draft);
    if (validated.shopId !== this.#input.shopId || validated.businessDayId !== this.#input.dayId)
      throw Error('Managed POS draft scope mismatch.');
    return commandStatus(
      await this.#request('SUBMIT_POS', { commandId, configurationVersion, draft: validated }),
      commandId,
    );
  }
  async prepareClose(sealId: string) {
    this.#requireSignIn();
    uuid(sealId);
    return closeStatus(await this.#request('CLOSE_PREPARE', { sealId }), this.#input.dayId, sealId);
  }
  async closeStatus(sealId: string) {
    this.#requireSignIn();
    uuid(sealId);
    return closeStatus(await this.#request('CLOSE_STATUS', { sealId }), this.#input.dayId, sealId);
  }
  async previewClose(sealId: string) {
    this.#requireSignIn();
    uuid(sealId);
    return closePreview(
      await this.#request('CLOSE_PREVIEW', { sealId }),
      this.#input.dayId,
      sealId,
    );
  }
  async finalizeClose(input: {
    sealId: string;
    commandId: string;
    fingerprint: string;
    counts: readonly CloseCount[];
  }) {
    this.#requireSignIn();
    uuid(input.sealId);
    uuid(input.commandId);
    closeDigest(input.fingerprint);
    const result = await this.#request('CLOSE_FINALIZE', {
      ...input,
      counts: closeCounts(input.counts),
    });
    return closedOutcome(result, this.#input.dayId, input.sealId);
  }
  async disconnect() {
    this.#requireSignIn();
    const result = await this.#request('DISCONNECT_READY');
    if (result !== 'DISCONNECTED') throw new Error('Secondary disconnect not confirmed.');
    this.#signedIn = false;
    this.#presence = null;
  }
}
