import { describe, expect, it, vi } from 'vitest';
import { logSyncFailure, safeSyncDiagnostic } from './privacyDiagnostics';

describe('Operations sync diagnostic privacy', () => {
  it('retains a fixed database/domain code but never emits raw row content, hints, or messages', () => {
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      logSyncFailure('rejected materialization plan', {
        code: 'P0001',
        message: 'TUX_INVENTORY_RESERVATION_NOT_SETTLED synthetic-private-marker',
        details: 'synthetic-private-row',
        hint: 'synthetic-private-contact',
      });
      expect(logger).toHaveBeenCalledExactlyOnceWith(
        'operations-sync rejected materialization plan',
        { code: 'P0001', reasonCode: 'TUX_INVENTORY_RESERVATION_NOT_SETTLED' },
      );
      expect(JSON.stringify(logger.mock.calls)).not.toContain('synthetic-private');
    } finally {
      logger.mockRestore();
    }
  });

  it('maps unrecognized codes and dynamic family suffixes to non-sensitive fixed values', () => {
    expect(
      safeSyncDiagnostic({
        code: 'synthetic-private-code',
        message: 'TUX_SYNC_synthetic-private-suffix',
      }),
    ).toEqual({ code: 'UNCLASSIFIED', reasonCode: 'TUX_SYNC_REJECTED' });
    expect(safeSyncDiagnostic(new Error('synthetic-private-message'))).toEqual({
      code: 'UNCLASSIFIED',
    });
    expect(safeSyncDiagnostic(null)).toEqual({ code: 'UNCLASSIFIED' });
    expect(safeSyncDiagnostic({ code: '23514', details: 'synthetic-private-details' })).toEqual({
      code: '23514',
    });
  });
});
