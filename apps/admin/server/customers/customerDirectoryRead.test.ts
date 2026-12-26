import { describe, expect, it, vi } from 'vitest';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { readCustomerDirectory, readCustomerProfile } from './crmStore.js';
const businessId = '10000000-0000-4000-8000-000000000001',
  shopId = '20000000-0000-4000-8000-000000000001',
  customerId = '30000000-0000-4000-8000-000000000001',
  contactId = '40000000-0000-4000-8000-000000000001',
  orderId = '50000000-0000-4000-8000-000000000001',
  employeeId = '60000000-0000-4000-8000-000000000001';
const customer = {
  id: customerId,
  displayName: 'Mona',
  normalizedPhone: '+201012345678',
  orderCount: 1,
  lifetimeSpendMinor: 10500,
  lastOrderAt: '2026-12-26T12:00:00Z',
  lastOrderValueMinor: 12500,
  lastOrderStatus: 'DONE',
};
const result = {
  ok: true,
  shopId,
  customers: [customer],
  topCustomer: customer,
  totalCustomers: 20,
  matchingCustomers: 1,
  canViewSpend: true,
};
function fixture(linked = true) {
  const rpc = vi.fn(async () => result);
  const select = vi.fn(async (table: string, q: URLSearchParams) => {
    if (table === 'customer_shop_links') {
      expect(q.get('business_id')).toBe(`eq.${businessId}`);
      expect(q.get('shop_id')).toBe(`eq.${shopId}`);
      return linked
        ? [
            {
              shop_id: shopId,
              canonical_customer_id: customerId,
              legacy_customer_contact_id: contactId,
            },
          ]
        : [];
    }
    if (table === 'orders') {
      expect(q.get('shop_id')).toBe(`eq.${shopId}`);
      expect(q.get('customer_contact_id')).toBe(`in.(${contactId})`);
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
      ];
    }
    if (table === 'customer_addresses') return [];
    throw new Error(table);
  });
  return { rpc, select, client: { rpc, select } as unknown as AdminSupabaseClient };
}
describe('authoritative customer directory', () => {
  it('forwards global sort, search and pagination to one scoped rpc', async () => {
    const { client, rpc, select } = fixture();
    const r = await readCustomerDirectory(client, {
      employeeId,
      shopId,
      query: 'Mona',
      sort: 'spend',
      limit: 10,
      offset: 10,
    });
    expect(r.topCustomer).toEqual(customer);
    expect(r.totalCustomers).toBe(20);
    expect(rpc).toHaveBeenCalledWith('admin_customer_directory_v1', {
      p_actor_employee_id: employeeId,
      p_shop_id: shopId,
      p_query: 'Mona',
      p_sort: 'spend',
      p_limit: 10,
      p_offset: 10,
      p_customer_id: null,
    });
    expect(select).not.toHaveBeenCalled();
  });
  it('uses actual order IDs, skips order read for restricted users and denies unlinked profile', async () => {
    const { client, select } = fixture();
    const profile = await readCustomerProfile(client, {
      businessId,
      employeeId,
      shopId,
      customerId,
      includeOrders: true,
    });
    expect(profile?.orders.map((row) => row.id)).toEqual([orderId]);
    expect(profile?.lifetimeSpendMinor).toBe(10500);
    select.mockClear();
    expect(
      (
        await readCustomerProfile(client, {
          businessId,
          employeeId,
          shopId,
          customerId,
          includeOrders: false,
        })
      )?.orders,
    ).toEqual([]);
    expect(select.mock.calls.some((call) => call[0] === 'orders')).toBe(false);
    const unlinked = fixture(false);
    expect(
      await readCustomerProfile(unlinked.client, {
        businessId,
        employeeId,
        shopId,
        customerId,
        includeOrders: true,
      }),
    ).toBeNull();
    expect(unlinked.rpc).not.toHaveBeenCalled();
  });
  it('fails closed on a crossed shop response', async () => {
    const { client, rpc } = fixture();
    rpc.mockResolvedValueOnce({ ...result, shopId: '20000000-0000-4000-8000-000000000002' });
    await expect(
      readCustomerDirectory(client, {
        employeeId,
        shopId,
        query: '',
        sort: 'name',
        limit: 10,
        offset: 0,
      }),
    ).rejects.toThrow('customer_directory_backend_contract_invalid');
  });
});
