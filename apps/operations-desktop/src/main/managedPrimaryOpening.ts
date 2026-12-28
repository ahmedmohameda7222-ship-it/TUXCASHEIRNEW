import { randomUUID } from 'node:crypto';
import type { ShopId, DeviceId, WorkerId } from '@tux/domain';
import type { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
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
