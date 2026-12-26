import { describe, expect, it, vi } from 'vitest';
import handler from '../../api/admin/orders.js';
describe('retired Admin resources', () => {
  for (const name of ['alerts', 'operations-health', 'audit', 'approvals', 'approval-rules']) {
    it('does not fall back to order data for ' + name, async () => {
      const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
      await handler(
        { method: 'GET', url: '/api/admin/orders?__adminResource=' + name, headers: {} } as never,
        res as never,
      );
      expect(res.statusCode).toBe(404);
      expect(res.end).toHaveBeenCalledWith(expect.stringContaining('resource_not_found'));
    });
  }
});
