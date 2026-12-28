import {
  parsePrivateRealtimeLease,
  startPrivateRealtimeHints,
  connectPrivateRealtime,
  type PrivateRealtimeLease,
} from '@tux/sync';
export type { RealtimeHintConnector } from '@tux/sync';
export type AdminRealtimeLease = PrivateRealtimeLease;
export const connectPrivateAdminRealtime = connectPrivateRealtime;
export const parseAdminRealtimeLease = (value: unknown, shopId: string) =>
  parsePrivateRealtimeLease(value, shopId, 'admin');
export const startAdminRealtimeHints = (
  input: Omit<Parameters<typeof startPrivateRealtimeHints>[0], 'namespace'>,
) => startPrivateRealtimeHints({ ...input, namespace: 'admin' });
