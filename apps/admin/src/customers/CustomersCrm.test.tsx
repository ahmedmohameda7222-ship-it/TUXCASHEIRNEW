import type { CustomerProfile } from '@tux/admin-contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Router } from 'wouter';
import { CustomerDetailPage } from './CustomerDetailPage';
const customer: CustomerProfile = {
  id: 'customer-id',
  displayName: 'Mona',
  normalizedPhone: '+201012345678',
  orderCount: 1,
  lifetimeSpendMinor: 150000,
  lastOrderAt: '2026-12-26T12:00:00Z',
  lastOrderValueMinor: 150000,
  lastOrderStatus: 'DONE',
  addresses: [{ id: 'address-id', address: 'Road 9, Maadi' }],
  orders: [
    {
      id: 'actual-order-id',
      displayOrderNo: 123,
      status: 'DONE',
      totalMinor: 150000,
      createdAt: '2026-12-26T12:00:00Z',
      orderType: 'Delivery',
    },
  ],
};
describe('Customers profile', () => {
  it('renders actual order history and no retired CRM controls', () => {
    const html = renderToStaticMarkup(
      <Router ssrPath="/customers/customer-id">
        <CustomerDetailPage customer={customer} canMerge canViewOrders onMerge={vi.fn()} />
      </Router>,
    );
    for (const value of [
      'Mona',
      '+201012345678',
      'Road 9, Maadi',
      'Order history',
      '123',
      '/orders/actual-order-id',
      'EGP 1,500.00',
      'Merge duplicate',
    ])
      expect(html).toContain(value);
    for (const value of ['Loyalty', 'CRM settings', 'Segments', 'Notes', 'Email', 'linked shops'])
      expect(html).not.toContain(value);
  });
  it('does not expose a link to order details without orders permission', () => {
    const html = renderToStaticMarkup(
      <Router ssrPath="/customers/customer-id">
        <CustomerDetailPage
          customer={customer}
          canMerge={false}
          canViewOrders={false}
          onMerge={vi.fn()}
        />
      </Router>,
    );
    expect(html).not.toContain('/orders/actual-order-id');
    expect(html).not.toContain('Merge duplicate');
  });
});
