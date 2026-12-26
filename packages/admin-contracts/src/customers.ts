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

/** Current shop only. Completed-order value is gross order total, not a financial net-revenue metric. */
export type CustomerDirectoryEntry = {
  id: string;
  displayName: string | null;
  normalizedPhone: string;
  orderCount: number;
  completedOrderValueMinor: number;
  lastOrderAt: string | null;
};

export type CustomerOrderEntry = {
  id: string;
  displayOrderNo: number;
  status: AdminOrderStatus;
  totalMinor: number;
  createdAt: string;
  orderType: string;
};

export type CustomerProfile = CustomerDirectoryEntry & {
  addresses: readonly { id: string; address: string }[];
  orders: readonly CustomerOrderEntry[];
};
