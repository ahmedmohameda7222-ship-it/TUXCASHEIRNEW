import { describe, expect, it, vi } from 'vitest';
import { readAccountHistory } from './financeApi.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
const business = '10000000-0000-4000-8000-000000000001',
  shop = '10000000-0000-4000-8000-000000000002',
  otherShop = '10000000-0000-4000-8000-000000000003',
  cash = '20000000-0000-4000-8000-000000000001',
  bank = '20000000-0000-4000-8000-000000000002',
  command = 'plan7:30000000-0000-4000-8000-000000000001';
const account = { id: cash, business_id: business, shop_id: shop, name: 'Till cash' },
  peer = { id: bank, business_id: business, shop_id: shop as string | null, name: 'Branch bank' };
const outgoing = {
  id: 'out',
  movement_type: 'TRANSFER_OUT',
  amount_minor: -2000,
  command_id: command,
  finance_account_id: cash,
  shop_id: shop,
  business_id: business,
  created_at: '2026-12-26T08:00:00Z',
};
const incoming = {
  ...outgoing,
  id: 'in',
  movement_type: 'TRANSFER_IN',
  finance_account_id: bank,
  amount_minor: 2000,
};
function fixture(counterpart = peer, paired = incoming) {
  const select = vi.fn(async (table: string, q: URLSearchParams) => {
    expect(q.get('business_id')).toBe('eq.' + business);
    if (table === 'finance_accounts')
      return q.get('id') === 'eq.' + cash ? [account] : [counterpart];
    if (table === 'finance_movements') {
      if (q.get('finance_account_id') === 'eq.' + cash) return [outgoing];
      expect(q.get('command_id')).toContain(command);
      expect(q.get('shop_id')).toBe('eq.' + shop);
      return [paired];
    }
    throw new Error(table);
  });
  return { client: { select } as unknown as AdminSupabaseClient };
}
describe('Finance transfer history', () => {
  it('labels exact endpoints from immutable paired movements', async () => {
    const { client } = fixture();
    expect(await readAccountHistory(client, business, shop, 'OWNER', cash, null)).toMatchObject({
      movements: [{ fromAccountLabel: 'Till cash', toAccountLabel: 'Branch bank' }],
    });
  });
  it('does not disclose another shop account', async () => {
    const { client } = fixture({ ...peer, shop_id: otherShop });
    expect(await readAccountHistory(client, business, shop, 'MANAGER', cash, null)).toMatchObject({
      movements: [{ fromAccountLabel: 'Till cash', toAccountLabel: null }],
    });
  });
  it('does not disclose a business-scoped counterpart to a manager', async () => {
    const { client } = fixture({ ...peer, shop_id: null });
    expect(await readAccountHistory(client, business, shop, 'MANAGER', cash, null)).toMatchObject({
      movements: [{ fromAccountLabel: 'Till cash', toAccountLabel: null }],
    });
  });
  it('permits a scoped owner to see a business account', async () => {
    const { client } = fixture({ ...peer, shop_id: null });
    expect(await readAccountHistory(client, business, shop, 'OWNER', cash, null)).toMatchObject({
      movements: [{ fromAccountLabel: 'Till cash', toAccountLabel: 'Branch bank' }],
    });
  });
  it('does not disclose another business account', async () => {
    const { client } = fixture({ ...peer, business_id: 'foreign' });
    expect(await readAccountHistory(client, business, shop, 'OWNER', cash, null)).toMatchObject({
      movements: [{ fromAccountLabel: 'Till cash', toAccountLabel: null }],
    });
  });
  it('does not infer mismatched or cross-shop peer from amounts', async () => {
    const { client } = fixture(peer, { ...incoming, amount_minor: 2001, shop_id: otherShop });
    expect(await readAccountHistory(client, business, shop, 'OWNER', cash, null)).toMatchObject({
      movements: [{ fromAccountLabel: 'Till cash', toAccountLabel: null }],
    });
  });
});
