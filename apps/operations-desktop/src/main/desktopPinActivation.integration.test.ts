import { randomUUID, pbkdf2Sync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApplicationCommandCoordinator,
  OperationsConfigurationSyncService,
  OperationsSessionService,
  OperationsWorkerAuthenticationService,
  type WorkerCredentialStore,
} from '@tux/application';
import { instant, parseEntityId, type ShopId, type WorkerId } from '@tux/domain';
import { SqliteOperationsDatabase, SqliteOperatorSessionReadModel } from '@tux/persistence/sqlite';
import type { SupabaseDeviceSessionRecord, SupabaseDeviceSessionResolution } from '@tux/sync';
import { DesktopPinActivation } from './desktopPinActivation';
import { NodePbkdf2PinVerifier } from './pinVerifier';
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { force: true, recursive: true });
});
const shopId = parseEntityId<ShopId>('73900000-0000-4000-8000-000000000001');
const workerId = parseEntityId<WorkerId>('73900000-0000-4000-8000-000000000002');
const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const digest = pbkdf2Sync('1234', salt, 210000, 32, 'sha256');
const shop = { id: shopId, name: 'Independent Restaurant', active: true };
const worker = {
  id: workerId,
  shopId,
  displayName: 'Fixture Worker',
  pinHash: `pbkdf2-sha256$210000$${salt.toString('hex')}$${digest.toString('hex')}`,
  active: true,
};
const remote: SupabaseDeviceSessionRecord = {
  shopId,
  deviceId: '73900000-0000-4000-8000-000000000003',
  accessToken: 'fixture-token',
  refreshToken: 'fixture-refresh',
  expiresAt: 9999999999,
};
describe('Desktop first-PIN and offline restart on real SQLite', () => {
  it('starts fresh, rejects wrong PIN, hydrates once, preserves the day and supports authenticated offline restart', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tux-first-pin-'));
    directories.push(folder);
    const file = join(folder, 'operations.sqlite');
    let saved: SupabaseDeviceSessionRecord | null = null;
    let offline = false,
      revoked = false,
      bootstraps = 0;
    async function open() {
      const database = new SqliteOperationsDatabase(file);
      await database.initialize();
      const reader = new SqliteOperatorSessionReadModel(file);
      const pinVerifier = new NodePbkdf2PinVerifier();
      const session = new OperationsSessionService(database, reader, pinVerifier, {
        now: () => instant('2026-12-26T14:00:00Z'),
        createUuid: randomUUID,
      });
      const auth = {
        authenticate: async (pin: string) =>
          offline
            ? ({ status: 'UNAVAILABLE', message: 'offline' } as const)
            : pin === '1234'
              ? ({ status: 'AUTHENTICATED', worker } as const)
              : ({ status: 'REJECTED', message: 'Invalid PIN' } as const),
      };
      const credentialStore: WorkerCredentialStore = {
        put: async (value) => database.transaction((tx) => tx.workers.put(value)),
        fenceMatchingPin: async () => {},
      };
      const authentication = new OperationsWorkerAuthenticationService(
        session,
        auth,
        credentialStore,
      );
      const resolver = async (): Promise<SupabaseDeviceSessionResolution> =>
        revoked
          ? { status: 'AUTHORITATIVELY_INVALID', message: 'revoked' }
          : offline
            ? { status: 'TRANSPORT_UNAVAILABLE', message: 'offline' }
            : saved
              ? { status: 'VALID', session: saved }
              : { status: 'NOT_ENROLLED', message: 'new installation' };
      const activation = new DesktopPinActivation({
        session,
        closeLocalSession: () => session.signOut(),
        authenticateActivated: (pin) => authentication.submitPin(pin),
        authenticator: auth,
        resolveDevice: resolver,
        bootstrap: async (pin) => {
          if (pin !== '1234') throw Error('Invalid PIN');
          bootstraps++;
          return { session: remote, shop, worker };
        },
        saveDevice: async (record) => {
          saved = record;
        },
        listActiveShops: () => reader.listActiveShops(),
        installShop: (value) => database.transaction((tx) => tx.shops.put(value)),
        syncConfiguration: async (id) => {
          const categoryId = '73900000-0000-4000-8000-000000000004';
          const productId = '73900000-0000-4000-8000-000000000005';
          const modifierId = '73900000-0000-3000-1000-000000000006';
          const inventoryItemId = '73900000-0000-0000-1000-000000000007';
          const bundle = {
            snapshot: {
              shopId: id,
              version: 1,
              updatedAt: instant('2026-12-26T14:00:00Z'),
              categories: [
                { id: categoryId, shopId: id, name: 'Meals', sortOrder: 0, active: true },
              ],
              products: [
                {
                  id: productId,
                  shopId: id,
                  categoryId,
                  name: 'Meal',
                  description: null,
                  priceMinor: 10000,
                  imageKey: null,
                  active: true,
                  soldOut: false,
                  isCombo: false,
                  sortOrder: 0,
                },
              ],
              modifiers: [
                {
                  id: modifierId,
                  shopId: id,
                  name: 'Extra',
                  priceMinor: 500,
                  standaloneProductId: null,
                  active: true,
                  sortOrder: 0,
                },
              ],
              productModifierLinks: [
                { shopId: id, productId, modifierId, maxQuantity: 2, sortOrder: 0 },
              ],
              comboBeverageOptions: [],
              recipeLines: [{ shopId: id, productId, inventoryItemId, quantityMicros: 1000000 }],
              orderTypes: [],
              paymentMethods: [],
              deliveryZones: [],
            },
            inventoryItems: [
              {
                id: inventoryItemId,
                shopId: id,
                name: 'Ingredient',
                unitLabel: 'g',
                trackingMode: 'RECIPE_TRACKED',
                active: true,
              },
            ],
          };
          const sync = new OperationsConfigurationSyncService(
            database,
            new ApplicationCommandCoordinator(),
            { discoverVersion: async () => 1, fetchCompleteConfiguration: async () => bundle },
          );
          const outcome = await sync.sync(id);
          return (
            outcome.status === 'APPLIED' ||
            (outcome.status === 'UP_TO_DATE' && outcome.version !== null)
          );
        },
      });
      return {
        activation,
        database,
        reader,
        session,
        close: async () => {
          await reader.close();
          await database.close();
        },
      };
    }
    let runtime = await open();
    try {
      expect((await runtime.activation.getState()).ok).toBe(true);
      expect((await runtime.activation.submitPin('9999')).ok).toBe(false);
      expect(await runtime.reader.listActiveShops()).toEqual([]);
      const first = await runtime.activation.submitPin('1234');
      if (!first.ok || first.value.status !== 'ACTIVE') throw Error(JSON.stringify(first));
      const day = first.value.businessDayId;
      expect(first.value.operator.id).toBe(workerId);
      expect(bootstraps).toBe(1);
      await runtime.close();
      offline = true;
      runtime = await open();
      const recovered = await runtime.activation.getState();
      expect(
        recovered.ok &&
          recovered.value.status === 'ACTIVE' &&
          recovered.value.businessDayId === day,
      ).toBe(true);
      await runtime.session.signOut();
      expect((await runtime.activation.submitPin('9999')).ok).toBe(false);
      const offlinePin = await runtime.activation.submitPin('1234');
      expect(
        offlinePin.ok &&
          offlinePin.value.status === 'ACTIVE' &&
          offlinePin.value.businessDayId === day,
      ).toBe(true);
      expect(bootstraps).toBe(1);
      revoked = true;
      offline = false;
      const fenced = await runtime.activation.getState();
      expect(fenced.ok && fenced.value.status !== 'ACTIVE').toBe(true);
      expect((await runtime.activation.submitPin('1234')).ok).toBe(false);
    } finally {
      await runtime.close();
    }
  });
});
