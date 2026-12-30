import { describe, expect, it } from 'vitest';
import {
  accountConfiguration,
  googleRedirect,
  parseHistory,
  parseProfile,
  validatedProfile,
} from './accountContract';

const enabled = {
  VITE_MENU_CUSTOMER_AUTH_ENABLED: 'true',
  VITE_SUPABASE_URL: 'https://test.supabase.co',
};
const jwt = (role: string) => 'header.' + btoa(JSON.stringify({ role })).replace(/=/g, '') + '.sig';

describe('Menu customer account boundaries', () => {
  it('is off by default, denies private keys, and accepts only public auth config', () => {
    expect(
      accountConfiguration({
        ...enabled,
        VITE_MENU_CUSTOMER_AUTH_ENABLED: undefined,
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      }),
    ).toBeNull();
    expect(
      accountConfiguration({ ...enabled, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_test' }),
    ).toBeNull();
    expect(
      accountConfiguration({ ...enabled, VITE_SUPABASE_PUBLISHABLE_KEY: jwt('service_role') }),
    ).toBeNull();
    expect(
      accountConfiguration({ ...enabled, VITE_SUPABASE_PUBLISHABLE_KEY: jwt('anon') }),
    ).toEqual({ url: 'https://test.supabase.co', key: jwt('anon') });
    expect(
      accountConfiguration({
        ...enabled,
        VITE_SUPABASE_URL: 'http://remote.example',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      }),
    ).toBeNull();
    expect(
      accountConfiguration({
        ...enabled,
        VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      }),
    ).not.toBeNull();
  });
  it('Google requires explicit enablement and the exact trusted HTTPS or loopback origin', () => {
    const origin = 'https://tux-menu.vercel.app';
    const options = { enabled: 'true', origin };
    expect(googleRedirect(options, origin)).toBe(origin + '/account/google');
    expect(googleRedirect({ origin }, origin)).toBeNull();
    expect(googleRedirect(options, 'https://untrusted.example')).toBeNull();
    for (const invalid of [
      'https://tux-menu.vercel.app/path',
      'https://a:b@tux-menu.vercel.app',
      'https://tux-menu.vercel.app?next=x',
      'http://tux-menu.vercel.app',
      'https://*.vercel.app',
    ]) {
      expect(googleRedirect({ enabled: 'true', origin: invalid }, invalid)).toBeNull();
    }
    const loopback = 'http://127.0.0.1:4179';
    expect(googleRedirect({ enabled: 'true', origin: loopback }, loopback)).toBe(
      loopback + '/account/google',
    );
  });
  it('normalizes contact without treating it as account identity', () => {
    expect(validatedProfile('Ahmed ', '+20 1012345678')).toEqual({
      name: 'Ahmed',
      contactNumber: '01012345678',
    });
    expect(() => validatedProfile('Ahmed', '1234')).toThrow();
    expect(() => validatedProfile(' ', '01012345678')).toThrow();
    expect(() =>
      parseProfile({ user_id: 'other', name: 'Other', contact_number: '01012345678' }, 'self'),
    ).toThrow();
  });
  it('only accepts real tracking statuses and projects history without retaining raw secrets', () => {
    const row = {
      orderNumber: 'ON-123',
      status: 'READY_FOR_PICKUP',
      createdAt: '2026-12-27T00:00:00Z',
      updatedAt: '2026-12-27T00:10:00Z',
      estimatedItemsSubtotalMinor: 12345,
      items: [{ productName: 'Double', quantity: 2, note: 'hidden' }],
      trackingToken: 'not rendered',
    };
    const accepted = parseHistory({ schemaVersion: 1, orders: [row], nextCursor: null });
    expect(accepted.orders[0]).toEqual({
      orderNumber: row.orderNumber,
      status: row.status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      estimatedItemsSubtotalMinor: 12345,
      items: [{ productName: 'Double', quantity: 2 }],
    });
    expect(JSON.stringify(accepted)).not.toContain('trackingToken');
    expect(() =>
      parseHistory({
        schemaVersion: 1,
        orders: [{ ...row, orderNumber: 'ON-0002' }],
        nextCursor: null,
      }),
    ).toThrow();
    expect(() =>
      parseHistory({ schemaVersion: 1, orders: [{ ...row, status: 'DONE' }], nextCursor: null }),
    ).toThrow();
    expect(() =>
      parseHistory({
        schemaVersion: 1,
        orders: [{ ...row, estimatedItemsSubtotalMinor: Number.MAX_SAFE_INTEGER + 1 }],
        nextCursor: null,
      }),
    ).toThrow();
    expect(() =>
      parseHistory({
        schemaVersion: 1,
        orders: [],
        nextCursor: { createdAt: row.createdAt, requestId: 'invalid' },
      }),
    ).toThrow();
  });
});

it('preserves only safe explicitly customer-visible rejection and fulfillment status in history', () => {
  const base = {
    orderNumber: 'ON-9',
    createdAt: '2026-12-27T00:00:00Z',
    updatedAt: '2026-12-27T00:10:00Z',
    estimatedItemsSubtotalMinor: 12000,
    items: [],
  };
  const page = (row: unknown) =>
    parseHistory({ schemaVersion: 1, orders: [row], nextCursor: null });
  expect(
    page({
      ...base,
      status: 'REJECTED',
      rejectionReason: 'Sorry, sold out.',
      internalReason: 'private',
    }).orders[0],
  ).toMatchObject({ status: 'REJECTED', rejectionReason: 'Sorry, sold out.' });
  expect(
    JSON.stringify(page({ ...base, status: 'REJECTED', internalReason: 'private' })),
  ).not.toContain('private');
  expect(
    page({ ...base, status: 'DELIVERED', fulfillmentPreference: 'DELIVERY' }).orders[0],
  ).toMatchObject({ status: 'DELIVERED', fulfillmentPreference: 'DELIVERY' });
  expect(() =>
    page({ ...base, status: 'READY_FOR_PICKUP', fulfillmentPreference: 'DELIVERY' }),
  ).toThrow();
  expect(() =>
    page({ ...base, status: 'REJECTED', rejectionReason: '<script>private</script>' }),
  ).toThrow();
  expect(() => page({ ...base, status: 'PREPARING', rejectionReason: 'private' })).toThrow();
});

it('keeps duplicate display references distinct by owner-only request ID and rejects malformed IDs', () => {
  const row = {
    orderNumber: 'ON-1',
    status: 'SUBMITTED',
    createdAt: '2026-12-28T15:00:00Z',
    updatedAt: '2026-12-28T15:00:00Z',
    estimatedItemsSubtotalMinor: 12000,
    items: [],
  };
  const today = { ...row, requestId: '11111111-1111-4111-8111-111111111111' };
  const yesterday = {
    ...row,
    createdAt: '2026-12-27T15:00:00Z',
    requestId: '22222222-2222-4222-8222-222222222222',
  };
  expect(
    parseHistory({ schemaVersion: 1, orders: [today, yesterday], nextCursor: null }).orders,
  ).toEqual([today, yesterday]);
  expect(() =>
    parseHistory({ schemaVersion: 1, orders: [{ ...row, requestId: 'ON-1' }], nextCursor: null }),
  ).toThrow();
});

it.each(['٠١٠١٢٣٤٥٦٧٨', '۰۱۰۱۲۳۴۵۶۷۸'])(
  'accepts the same Egyptian phone digits as checkout: %s',
  (phone) => {
    expect(validatedProfile('Ahmed', phone).contactNumber).toBe('01012345678');
  },
);
