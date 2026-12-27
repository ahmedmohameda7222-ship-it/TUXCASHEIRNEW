import {
  err,
  type AuthoritativeWorkerAuthenticator,
  type OperationsSessionResult,
  type WorkerAuthenticationLocalSession,
} from '@tux/application';
import type { Shop, ShopId, Worker } from '@tux/domain';
import type { SupabaseDeviceSessionRecord, SupabaseDeviceSessionResolution } from '@tux/sync';

/** The backend identifies the sole restaurant. A local installation remains scoped
 * to its verified identity; no location is baked into the desktop distribution. */
export class DesktopPinActivation {
  #tail: Promise<void> = Promise.resolve();
  constructor(
    private readonly input: {
      session: WorkerAuthenticationLocalSession;
      authenticateActivated: (pin: string) => Promise<OperationsSessionResult>;
      closeLocalSession: () => Promise<OperationsSessionResult>;
      authenticator: AuthoritativeWorkerAuthenticator;
      resolveDevice: () => Promise<SupabaseDeviceSessionResolution>;
      bootstrap: (
        pin: string,
        existingDeviceId?: string,
      ) => Promise<{ session: SupabaseDeviceSessionRecord; shop: Shop; worker: Worker }>;
      saveDevice: (session: SupabaseDeviceSessionRecord) => Promise<void>;
      listActiveShops: () => Promise<readonly Shop[]>;
      installShop: (shop: Shop) => Promise<void>;
      syncConfiguration: (shopId: ShopId) => Promise<boolean>;
      verifyDayBeforeResume?: (shopId: ShopId, offline: boolean) => Promise<boolean>;
    },
  ) {}
  async getState(): Promise<OperationsSessionResult> {
    const state = await this.input.session.getState();
    if (!state.ok || state.value.status !== 'ACTIVE') return state;
    const remote = await this.input.resolveDevice();
    if (
      remote.status === 'TRANSPORT_UNAVAILABLE' ||
      (remote.status === 'VALID' && remote.session.shopId === state.value.shopId)
    ) {
      try {
        await this.input.verifyDayBeforeResume?.(
          state.value.shopId,
          remote.status === 'TRANSPORT_UNAVAILABLE',
        );
        return state;
      } catch (cause) {
        return err({
          code: 'REMOTE_SYNC_ERROR',
          message: cause instanceof Error ? cause.message : 'Business Day recovery is required.',
        });
      }
    }
    if (
      remote.status === 'VALID' ||
      remote.status === 'NOT_ENROLLED' ||
      remote.status === 'AUTHORITATIVELY_INVALID'
    )
      return this.input.closeLocalSession();
    return err({ code: 'REMOTE_SYNC_ERROR', message: remote.message });
  }
  submitPin(pin: string): Promise<OperationsSessionResult> {
    const operation = this.#tail.then(() => this.#submit(pin));
    this.#tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
  async #submit(pin: string): Promise<OperationsSessionResult> {
    if (!/^\d{4,12}$/.test(pin))
      return err({ code: 'PIN_AUTH_ERROR', message: 'Enter a valid worker PIN.' });
    const state = await this.input.session.getState();
    if (!state.ok) return state;
    try {
      const shops = await this.input.listActiveShops();
      if (shops.length > 1)
        throw new Error('This installation has conflicting restaurant records.');
      const cachedShop = shops[0];
      const activated = state.value.status !== 'CONFIGURATION_REQUIRED';
      if (activated && (!cachedShop || cachedShop.id !== state.value.shopId))
        throw new Error('Local restaurant identity does not match the activated configuration.');
      const resolution = await this.input.resolveDevice();
      if (resolution.status === 'TRANSPORT_UNAVAILABLE' && activated)
        return this.input.authenticateActivated(pin);
      if (
        resolution.status === 'VALID' &&
        cachedShop &&
        resolution.session.shopId !== cachedShop.id
      )
        throw new Error('This installation is assigned to another restaurant.');
      if (resolution.status === 'VALID' && activated) return this.input.authenticateActivated(pin);
      let worker: Worker;
      if (resolution.status === 'NOT_ENROLLED' || (resolution.status === 'VALID' && !cachedShop)) {
        const result = await this.input.bootstrap(
          pin,
          resolution.status === 'VALID' ? resolution.session.deviceId : undefined,
        );
        if (
          !result.shop.active ||
          !result.worker.active ||
          result.session.shopId !== result.shop.id ||
          result.worker.shopId !== result.shop.id ||
          (cachedShop && cachedShop.id !== result.shop.id) ||
          (resolution.status === 'VALID' && resolution.session.shopId !== result.shop.id)
        )
          throw new Error('Restaurant identity is invalid.');
        // Write the real restaurant first. If interrupted before encrypted save,
        // next login verifies the PIN again; no invented names or stale cache.
        await this.input.installShop(result.shop);
        await this.input.saveDevice(result.session);
        worker = result.worker;
      } else if (resolution.status === 'VALID' && cachedShop) {
        const verified = await this.input.authenticator.authenticate(pin);
        if (verified.status !== 'AUTHENTICATED') throw new Error(verified.message);
        worker = verified.worker;
        if (!worker.active || worker.shopId !== cachedShop.id)
          throw new Error('Restaurant identity is invalid.');
      } else {
        throw new Error(
          'message' in resolution ? resolution.message : 'Could not verify restaurant.',
        );
      }
      if (!(await this.input.syncConfiguration(worker.shopId)))
        throw new Error(
          'Could not load restaurant configuration. Check the connection and sign in again.',
        );
      const existingDay = await this.input.verifyDayBeforeResume?.(worker.shopId, false);
      const signedIn = await this.input.session.submitAuthenticatedWorker(pin, worker);
      if (signedIn.ok && signedIn.value.status === 'ACTIVE' && existingDay === false)
        await this.input.verifyDayBeforeResume?.(worker.shopId, false);
      if (signedIn.ok && signedIn.value.status !== 'ACTIVE')
        throw new Error('Could not activate the restaurant. Sign in again.');
      return signedIn.ok && signedIn.value.status === 'ACTIVE' && existingDay
        ? { ok: true, value: { ...signedIn.value, existingDay: true } }
        : signedIn;
    } catch (cause) {
      return err({
        code: 'REMOTE_SYNC_ERROR',
        message: cause instanceof Error ? cause.message : 'Could not activate this device.',
      });
    }
  }
}
