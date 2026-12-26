import { describe, expect, it, vi } from 'vitest';
import handler from '../../api/admin/orders';
import type { AdminRequest, AdminResponse } from '../http';

describe('Admin order history HTTP boundary', () => {
  it.each(['order.cancel', 'order.refund', 'order.return'])(
    'rejects %s before invoking any authenticated backend or financial mutation',
    async (type) => {
      const setHeader = vi.fn();
      const end = vi.fn();
      const response = { setHeader, end, statusCode: 0 } as unknown as AdminResponse;
      const request = {
        method: 'POST',
        url: '/api/admin/orders',
        headers: {},
        body: { type, shopId: '10000000-0000-4000-8000-000000000001' },
      } as unknown as AdminRequest;
      await handler(request, response);
      expect(response.statusCode).toBe(405);
      expect(setHeader).toHaveBeenCalledWith('allow', 'GET');
      expect(end).toHaveBeenCalledWith(JSON.stringify({ error: 'orders_read_only' }));
    },
  );
});
