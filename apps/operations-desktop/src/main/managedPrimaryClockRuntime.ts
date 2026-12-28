import {
  createManagedClockAnchor,
  managedClockDecision,
  type NativeClockSample,
} from '@tux/application';
import type { BusinessDayId } from '@tux/domain';
import type { LocalOpeningIntent, SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import type { PrimaryReadyHttpGateway } from './primaryReadyConsumer';
/** The native main process must supply a verified boot identity. There is no
 * Date.now or renderer fallback when time authority cannot be confirmed. */
export async function refreshManagedPrimaryClock(input: {
  database: Pick<SqliteOperationsDatabase, 'persistPrimaryClockAnchor'>;
  gateway: Pick<PrimaryReadyHttpGateway, 'readPrimaryClock'>;
  intent: LocalOpeningIntent;
  businessDayId: BusinessDayId;
  sample: () => NativeClockSample;
}) {
  const sent = input.sample(),
    server = await input.gateway.readPrimaryClock(input.intent, input.businessDayId),
    received = input.sample();
  const anchor = createManagedClockAnchor({ ...server, sent, received });
  await input.database.persistPrimaryClockAnchor(input.intent, anchor);
  return managedClockDecision(anchor, input.businessDayId, received);
}
export async function readOfflineManagedPrimaryClock(input: {
  database: Pick<SqliteOperationsDatabase, 'readPrimaryClockAnchor'>;
  intent: LocalOpeningIntent;
  businessDayId: BusinessDayId;
  sample: () => NativeClockSample;
}) {
  const now = input.sample(),
    anchor = await input.database.readPrimaryClockAnchor(input.intent, now.bootIdentity);
  return anchor
    ? managedClockDecision(anchor, input.businessDayId, now)
    : { state: 'TIME_REVALIDATION_REQUIRED' as const };
}
