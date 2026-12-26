import { describe, expect, it, vi } from 'vitest';
import handler, { settingsCommandSchema } from '../../api/admin/settings';
import type { AdminRequest, AdminResponse } from '../http';

describe('retired settings UI/API boundary', () => {
  it.each(['shop-create', 'shop-copy-preview', 'payment-zone-rules'])(
    'rejects retired %s resource without a backend invocation',
    async (resource) => {
      const end = vi.fn();
      const response = { setHeader: vi.fn(), end, statusCode: 0 } as unknown as AdminResponse;
      await handler(
        {
          method: 'POST',
          url: `/api/admin/settings?__adminResource=${resource}`,
          headers: {},
        } as unknown as AdminRequest,
        response,
      );
      expect(response.statusCode).toBe(410);
      expect(end).toHaveBeenCalledTimes(1);
    },
  );
  it('only accepts the literal true publication intent on strongly validated restaurant writes', () => {
    const command = {
      type: 'shop.identity.update',
      shopId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      publishRestaurant: true,
      name: 'TUX Maadi',
      address: null,
      contactPhone: null,
      latitude: null,
      longitude: null,
      expectedSettingsVersion: 3,
      expectedIdentity: {
        name: 'TUX',
        address: null,
        contactPhone: null,
        latitude: null,
        longitude: null,
      },
    };
    expect(settingsCommandSchema.safeParse(command).success).toBe(true);
    expect(settingsCommandSchema.safeParse({ ...command, publishRestaurant: false }).success).toBe(
      false,
    );
    expect(settingsCommandSchema.safeParse({ ...command, role: 'OWNER' }).success).toBe(false);
  });
});
