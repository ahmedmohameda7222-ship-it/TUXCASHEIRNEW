import { describe, expect, it } from 'vitest';
import type { WhatsAppAdminResponse } from '@tux/admin-contracts';
import { whatsappConnectionState } from './WhatsAppConnection';

type ChannelStatus = Extract<WhatsAppAdminResponse, { view: 'channels' }>;
type HealthStatus = Extract<WhatsAppAdminResponse, { view: 'health' }>;
const channels: ChannelStatus = {
  view: 'channels',
  canManage: true,
  configured: true,
  rows: [
    {
      id: 'channel-1',
      provider: 'META_CLOUD_API',
      maskedBusinessPhone: '+20••••••1234',
      active: true,
    },
  ],
};
const verified: HealthStatus = {
  view: 'health',
  configured: true,
  state: 'HEALTHY',
  lastWebhookAt: '2026-12-26T20:00:00Z',
  lastOutboundAt: '2026-12-26T20:01:00Z',
  lastErrorCode: null,
};

describe('truthful WhatsApp connection state', () => {
  it('does not infer a working inbox from a saved number, an outbound ACK or a bad date', () => {
    for (const health of [
      { ...verified, state: 'UNKNOWN' as const },
      { ...verified, lastWebhookAt: null },
      { ...verified, lastWebhookAt: 'invalid' },
    ])
      expect(whatsappConnectionState(channels, health, false).label).toBe('Not connected');
  });
  it('requires exactly one active configured number and backend-confirmed recent webhook verification', () => {
    expect(whatsappConnectionState(channels, verified, false)).toMatchObject({
      label: 'Connected',
      tone: 'success',
    });
    expect(whatsappConnectionState(channels, { ...verified, configured: false }, false).label).toBe(
      'Not connected',
    );
    expect(whatsappConnectionState({ ...channels, configured: false }, verified, false).label).toBe(
      'Not connected',
    );
    expect(whatsappConnectionState({ ...channels, rows: [] }, verified, false).label).toBe(
      'Not connected',
    );
    expect(
      whatsappConnectionState(
        { ...channels, rows: [{ ...channels.rows[0]!, active: false }] },
        verified,
        false,
      ).label,
    ).toBe('Not connected');
    expect(
      whatsappConnectionState(
        { ...channels, rows: [...channels.rows, { ...channels.rows[0]!, id: 'duplicate' }] },
        verified,
        false,
      ).label,
    ).toBe('Needs attention');
  });
  it('shows no confirmed live status during initial loading, a stale/error state or a failed refresh', () => {
    expect(whatsappConnectionState(undefined, verified, false).label).toBe('Checking connection');
    expect(whatsappConnectionState(channels, undefined, false).label).toBe('Checking connection');
    expect(whatsappConnectionState(channels, verified, true).label).toBe('Connection unavailable');
    expect(whatsappConnectionState(channels, { ...verified, state: 'STALE' }, false).label).toBe(
      'Needs attention',
    );
    expect(whatsappConnectionState(channels, { ...verified, state: 'ERROR' }, false).label).toBe(
      'Needs attention',
    );
  });
});
