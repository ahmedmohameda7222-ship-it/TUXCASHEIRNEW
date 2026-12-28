import type { AdminOrderStatus } from './orders';

export type AdminCustomerIdentity = {
  id: string;
  businessId: string;
  normalizedPhone: string;
  displayName: string | null;
  mergedIntoCustomerId: string | null;
};

export type AdminCustomerMergeInput = {
  survivorCustomerId: string;
  mergedCustomerId: string;
  confirmed: boolean;
  commandId: string;
};

export type AdminCustomerMergeResult =
  | {
      ok: true;
      survivorCustomerId: string;
      mergedCustomerId: string;
      replayed: boolean;
    }
  | {
      ok: false;
      code: string;
    };

/** Current shop only. Lifetime spend is recognized allocated payments minus POSTED refunds. */
export type CustomerDirectoryEntry = {
  id: string;
  displayName: string | null;
  normalizedPhone: string;
  orderCount: number;
  lifetimeSpendMinor: number | null;
  lastOrderValueMinor: number | null;
  lastOrderStatus: AdminOrderStatus | null;
  lastOrderAt: string | null;
};

export type CustomerSort = 'name' | 'spend' | 'orders' | 'recent';

export type CustomerDirectoryResult = {
  customers: readonly CustomerDirectoryEntry[];
  topCustomer: CustomerDirectoryEntry | null;
  totalCustomers: number;
  matchingCustomers: number;
  canViewSpend: boolean;
};

export type CustomerOrderEntry = {
  id: string;
  displayOrderNo: number;
  displayOrderLabel?: string | null;
  status: AdminOrderStatus;
  totalMinor: number;
  createdAt: string;
  orderType: string;
};

export type CustomerProfile = CustomerDirectoryEntry & {
  addresses: readonly { id: string; address: string }[];
  orders: readonly CustomerOrderEntry[];
};
