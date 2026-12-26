import { describe, expect, it, vi } from 'vitest';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { readCustomerDirectory, readCustomerProfile } from './crmStore.js';

const businessId = '10000000-0000-4000-8000-000000000001';
const shopId = '20000000-0000-4000-8000-000000000001';
const customerId = '30000000-0000-4000-8000-000000000001';
const contactId = '40000000-0000-4000-8000-000000000001';
const orderId = '50000000-0000-4000-8000-000000000001';
const identity = { id: customerId, display_name: 'Mona', normalized_phone: '+201012345678' };
const link = {
  shop_id: shopId,
  canonical_customer_id: customerId,
  legacy_customer_contact_id: contactId,
};
function fixture(linked = true) {
  const select = vi.fn(async (table: string, query: URLSearchParams) => {
    if (table === 'customer_shop_links') {
      expect(query.get('business_id')).toBe(`eq.${businessId}`);
      expect(query.get('shop_id')).toBe(`eq.${shopId}`);
      return linked ? [link] : [];
    }
    if (table === 'business_customers') return [identity];
    if (table === 'orders') {
      expect(query.get('shop_id')).toBe(`eq.${shopId}`);
      expect(query.get('customer_contact_id')).toBe(`in.(${contactId})`);
      return [
        {
          id: orderId,
          customer_contact_id: contactId,
          display_order_no: 12,
          status: 'DONE',
          total_minor: 12500,
          created_at: '2026-12-26T12:00:00Z',
          order_type_label_snapshot: 'Delivery',
        },
        {
          id: '50000000-0000-4000-8000-000000000002',
          customer_contact_id: contactId,
          display_order_no: 11,
          status: 'CANCELLED',
          total_minor: 9000,
          created_at: '2026-12-25T12:00:00Z',
          order_type_label_snapshot: 'Delivery',
        },
      ];
    }
    if (table === 'customer_addresses') {
      expect(query.get('business_id')).toBe(`eq.${businessId}`);
      expect(query.get('canonical_customer_id')).toBe(`eq.${customerId}`);
      expect(query.get('or')).toContain(`shop_id.eq.${shopId}`);
      return [];
    }
    throw new Error(`Unexpected CRM fetch ${table}`);
  });
  return { select, client: { select } as unknown as AdminSupabaseClient };
}
describe('lean customer directory', () => {
  it('reads shop-scoped order facts without loyalty, segments or per-customer CRM fetches', async () => {
    const { client, select } = fixture();
    const result = await readCustomerDirectory(client, { businessId, shopId, query: '' });
    expect(result).toEqual([
      {
        id: customerId,
        displayName: 'Mona',
        normalizedPhone: '+201012345678',
        orderCount: 2,
        completedOrderValueMinor: 12500,
        lastOrderAt: '2026-12-26T12:00:00Z',
      },
    ]);
    expect(select).toHaveBeenCalledTimes(3);
  });
  it('returns actual linked order IDs and never reads an unlinked profile', async () => {
    const { client } = fixture();
    const result = await readCustomerProfile(client, { businessId, shopId, customerId });
    expect(result?.orders.map((row) => [row.id, row.status])).toEqual([
      [orderId, 'DONE'],
      ['50000000-0000-4000-8000-000000000002', 'CANCELLED'],
    ]);
    expect(result?.completedOrderValueMinor).toBe(12500);
    const unlinked = fixture(false);
    expect(
      await readCustomerProfile(unlinked.client, { businessId, shopId, customerId }),
    ).toBeNull();
    expect(unlinked.select).toHaveBeenCalledTimes(1);
  });
});
