import { randomUUID } from 'node:crypto';
import type { ShopId, DeviceId, WorkerId } from '@tux/domain';
import type { SqliteOperationsDatabase, LocalOpeningIntent } from '@tux/persistence/sqlite';
import type { PrimaryReadyHttpGateway } from './primaryReadyConsumer';
/** Staging preparation only. A durable local identity is fsynced before any
 * server open request. Neither server nor local proof enables normal sales. */
export async function prepareVerifiedManagedOpening(input: {
  database: Pick<
    SqliteOperationsDatabase,
    'prepareLocalPrimaryOpen' | 'hydratePreparedPrimaryOpen'
  >;
  gateway: Pick<PrimaryReadyHttpGateway, 'preparePrimaryOpen' | 'acknowledgePrimaryHydration'>;
  shopId: ShopId;
  deviceId: DeviceId;
  workerId: WorkerId;
  pin: string;
}) {
  const intent = await input.database.prepareLocalPrimaryOpen({
    shopId: input.shopId,
    deviceId: input.deviceId,
    workerId: input.workerId,
    activationId: randomUUID(),
    hydrationId: randomUUID(),
  });
  const prepared = await input.gateway.preparePrimaryOpen(intent, input.pin);
  if (prepared.state === 'RECOVERY_REQUIRED') return prepared;
  const proof = await input.database.hydratePreparedPrimaryOpen(prepared);
  await input.gateway.acknowledgePrimaryHydration(intent, proof);
  return {
    state: 'PREPARATION_RECORDED' as const,
    proof,
    requiresPreviousDayClose: prepared.requiresPreviousDayClose,
  };
}

/** Before activation compare the fully converged local stock ledger to a fresh
 * canonical watermark. A racing purchase triggers resync, never stock overwrite. */
export async function verifyPreparedStockBaseline(input: {
  database: Pick<SqliteOperationsDatabase, 'readPreparedLocalStockBaseline'>;
  gateway: Pick<PrimaryReadyHttpGateway, 'acknowledgePrimaryStockBaseline'>;
  intent: LocalOpeningIntent;
  synchronizeInventory: (shopId: ShopId) => Promise<unknown>;
}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await input.synchronizeInventory(input.intent.shopId);
    const proof = await input.database.readPreparedLocalStockBaseline(input.intent);
    if (
      (await input.gateway.acknowledgePrimaryStockBaseline(input.intent, proof)) ===
      'BASELINE_RECORDED'
    )
      return { state: 'BASELINE_RECORDED' as const, proof };
  }
  return { state: 'WAITING_FOR_STOCK_SYNC' as const };
}
