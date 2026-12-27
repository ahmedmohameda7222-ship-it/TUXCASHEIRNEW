import { instant } from '@tux/domain';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { syncStatusStore } from './syncStatus';
import { SyncStatusIndicator } from './SyncStatusIndicator';

describe('SyncStatusIndicator diagnostics', () => {
  it('shows an explicit owner review warning for unresolved order lifecycle conflicts', () => {
    syncStatusStore.setExternalSnapshot({
      state: 'SYNC_ISSUE',
      label: 'Sync issue',
      remoteConfigured: true,
      attentionRequired: true,
      pendingCount: 0,
      lastSuccessfulDeliveryAt: null,
      lastError:
        'Order 42 has conflicting local DONE and canonical CANCELLED lifecycle at revision 1. Owner reconciliation is required; the local order, outbox, and canonical feed are preserved.',
      nextRetryAt: null,
    });
    const html = renderToStaticMarkup(<SyncStatusIndicator />);
    expect(html).toContain('Owner order review required');
    expect(html).toContain('conflicting local DONE and canonical CANCELLED');
  });

  it('shows a visible stock count review instead of generic sync issue for a rejected Bulk Stock command', () => {
    syncStatusStore.setExternalSnapshot({
      state: 'SYNC_ISSUE',
      label: 'Sync issue',
      remoteConfigured: true,
      attentionRequired: true,
      pendingCount: 0,
      lastSuccessfulDeliveryAt: null,
      lastError: 'Bulk Stock rejected: available stock changed. The local movement was excluded.',
      nextRetryAt: null,
    });
    expect(renderToStaticMarkup(<SyncStatusIndicator compactReviewOnly />)).toContain(
      'Stock count review required',
    );
  });
  it('shows Retrying with pending count and exposes safe delivery diagnostics', () => {
    syncStatusStore.setExternalSnapshot({
      state: 'SYNC_RETRYING',
      label: 'Sync retrying',
      remoteConfigured: true,
      attentionRequired: false,
      pendingCount: 2,
      lastSuccessfulDeliveryAt: instant('2026-10-24T03:00:00.000Z'),
      lastError: 'Remote outbox endpoint rejected event with HTTP 401.',
      nextRetryAt: instant('2026-10-24T03:05:00.000Z'),
    });

    const html = renderToStaticMarkup(<SyncStatusIndicator />);

    expect(html).toContain('Sync retrying · 2 pending');
    expect(html).toContain('Last successful delivery: 2026-10-24T03:00:00.000Z');
    expect(html).toContain('Last error: Remote outbox endpoint rejected event with HTTP 401.');
    expect(html).toContain('Next retry: 2026-10-24T03:05:00.000Z');
  });
});
