export const SHOP_LIFECYCLE_STATES = ['ACTIVE', 'SUSPENDED', 'ARCHIVED'] as const;
export type ShopLifecycleState = (typeof SHOP_LIFECYCLE_STATES)[number];

export const PAYMENT_METHOD_CHANNELS = ['POS', 'ONLINE', 'BOTH'] as const;
export type PaymentMethodChannel = (typeof PAYMENT_METHOD_CHANNELS)[number];

export const ADMIN_REASON_FAMILIES = [
  'CANCELLATION',
  'REFUND_RETURN',
  'DISCOUNT_COMP',
  'WASTE',
  'STOCK_ADJUSTMENT',
  'CASH_VARIANCE',
  'PAY_IN',
  'PAY_OUT',
] as const;
export type AdminReasonFamily = (typeof ADMIN_REASON_FAMILIES)[number];

export const SHOP_HOURS_SERVICE_KINDS = ['OPEN', 'DELIVERY', 'ONLINE'] as const;
export type ShopHoursServiceKind = (typeof SHOP_HOURS_SERVICE_KINDS)[number];

export const SHOP_CONFIG_SCHEDULE_STATUSES = [
  'PENDING',
  'CLAIMED',
  'APPLIED',
  'FAILED',
  'CANCELLED',
] as const;
export type ShopConfigScheduleStatus = (typeof SHOP_CONFIG_SCHEDULE_STATUSES)[number];
export type ShopConfigScheduleOperation = 'PUBLISH_SETTINGS' | 'ONLINE_ORDERS_STATE';

export type SettingsChannelContext = { channel: Exclude<PaymentMethodChannel, 'BOTH'> };

export type AdminPaymentMethodConfiguration = {
  id: string;
  displayName: string;
  active: boolean;
  channel: PaymentMethodChannel;
};

export type AdminPaymentMethodDetail = AdminPaymentMethodConfiguration & {
  logicType: 'CASH' | 'CARD' | 'DIGITAL' | 'OTHER';
  requiresReconciliation: boolean;
  sortOrder: number;
  requiresReference: boolean;
  manualConfirmationRequired: boolean;
  refundAllowed: boolean;
  integrationReference: string | null;
  editVersion: number;
};

export type AdminShopSettingsSummary = {
  id: string;
  name: string;
  lifecycleState: ShopLifecycleState;
  lifecycleRevision?: number;
  active: boolean;
  address: string | null;
  contactPhone: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: 'Africa/Cairo';
  temporaryClosed: boolean;
  onlineOrdersPaused: boolean;
};

export type AdminSettingValue = { key: string; value: unknown; version: number };

export type AdminOrderTypeConfiguration = {
  id: string;
  name: string;
  behavior: 'TAKE_AWAY' | 'DINE_IN' | 'DELIVERY' | 'OTHER';
  active: boolean;
  sortOrder: number;
  editVersion: number;
};

export type AdminDeliveryZoneConfiguration = {
  id: string;
  name: string;
  feeMinor: number;
  active: boolean;
  sortOrder: number;
};

export type AdminReasonCodeConfiguration = {
  id: string;
  scope: 'BUSINESS' | 'SHOP';
  key: string;
  family: AdminReasonFamily;
  label: string;
  active: boolean;
  version: number;
};

export type AdminWeeklyHoursConfiguration = {
  id: string;
  serviceKind: ShopHoursServiceKind;
  dayOfWeek: number;
  timezone: 'Africa/Cairo';
  opensLocal: string;
  closesLocal: string;
  active: boolean;
};

export type AdminSpecialHoursConfiguration = {
  id: string;
  serviceDate: string;
  serviceKind: ShopHoursServiceKind;
  timezone: 'Africa/Cairo';
  closed: boolean;
  opensLocal: string | null;
  closesLocal: string | null;
  note: string | null;
};

export type AdminShopConfigSchedule = {
  id: string;
  operation: ShopConfigScheduleOperation;
  onlineOrdersPaused: boolean | null;
  status: ShopConfigScheduleStatus;
  timezone: 'Africa/Cairo';
  localScheduledAt: string;
  scheduledFor: string;
  attemptCount: number;
  terminalFailure: boolean;
  nextAttemptAt: string | null;
  lastError: string | null;
};

export type AdminSettingsWorkspace = {
  shop: AdminShopSettingsSummary;
  settingsVersion: number;
  businessDefaults: AdminSettingValue[];
  shopOverrides: AdminSettingValue[];
  orderTypes: AdminOrderTypeConfiguration[];
  paymentMethods: AdminPaymentMethodDetail[];
  deliveryZones: AdminDeliveryZoneConfiguration[];
  reasonCodes: AdminReasonCodeConfiguration[];
  weeklyHours: AdminWeeklyHoursConfiguration[];
  specialHours: AdminSpecialHoursConfiguration[];
  /** Filled by the trusted schedule projection in the Admin client workspace query. */
  shopConfigSchedules?: AdminShopConfigSchedule[];
};

export type ResolvedSetting<T = unknown> =
  | { source: 'shop'; value: T }
  | { source: 'business'; value: T }
  | { source: 'unset'; value: null };

export type ShopDeleteOrArchiveResult =
  { ok: true; action: 'ARCHIVED' } | { ok: true; action: 'DELETED' } | { ok: false; code: string };

export type SettingsPublishApprovalResult =
  | SettingsPublishResult
  | { ok: true; state: 'PENDING_APPROVAL'; approvalRequestId: string; idempotentReplay?: boolean }
  | { ok: true; idempotentReplay: true };

export type SettingsPublishResult =
  | { ok: true; settingsVersion: number; operationsConfigurationVersion: number }
  | { ok: false; code: 'stale_settings_version'; currentVersion: number }
  | { ok: false; code: string };

export type SettingWriteResult =
  | { ok: true; version: number }
  | { ok: false; code: 'stale_setting_version'; currentVersion: number }
  | { ok: false; code: string };

export type ReasonCodeWriteResult =
  | { ok: true; reasonCodeId: string; version: number }
  | { ok: false; code: 'stale_reason_code_version'; currentVersion: number }
  | { ok: false; code: string };

export type PaymentMethodCreateResult =
  | { ok: true; paymentMethodId: string; editVersion: number; idempotentReplay?: boolean }
  | { ok: true; state: 'PENDING_APPROVAL'; approvalRequestId: string }
  | { ok: true; idempotentReplay: true }
  | { ok: false; code: string; currentVersion?: number };

export type PaymentMethodUpdateResult =
  | CanonicalSettingsRowEditResult
  | { ok: true; state: 'PENDING_APPROVAL'; approvalRequestId: string; idempotentReplay?: boolean }
  | { ok: true; idempotentReplay: true };

export type CanonicalSettingsRowEditResult =
  | { ok: true; editVersion: number }
  | { ok: false; code: 'stale_settings_version'; currentVersion: number }
  | { ok: false; code: 'stale_edit_version'; currentVersion: number }
  | { ok: false; code: string };

export type ShopManagementWriteResult =
  | {
      ok: true;
      hoursId?: string;
      deactivated?: boolean;
      lifecycleRevision?: number;
      idempotentReplay?: boolean;
    }
  | {
      ok: true;
      state: 'PENDING_APPROVAL';
      approvalRequestId: string;
      idempotentReplay?: boolean;
    }
  | { ok: false; code: 'stale_shop_lifecycle'; currentVersion: number }
  | { ok: false; code: 'stale_settings_version'; currentVersion: number }
  | { ok: false; code: string };

export type SettingRestoreInput = {
  shopId: string;
  settingKey: string;
  expectedVersion: number;
};

export type SettingWriteInput = {
  shopId: string;
  settingKey: string;
  value: unknown;
  expectedVersion: number | null;
};

export type ShopLifecycleUpdateInput = {
  shopId: string;
  expectedState: 'ACTIVE' | 'SUSPENDED';
  targetState: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  expectedLifecycleRevision: number;
  requesterPin?: string;
};

export type ShopOperationalStateUpdateInput = {
  shopId: string;
  temporaryClosed: boolean;
  onlineOrdersPaused: boolean;
  expectedSettingsVersion: number;
};

export type ShopIdentityUpdateInput = {
  confirmLocation?: true;
  publishRestaurant?: true;
  shopId: string;
  name: string;
  address: string | null;
  contactPhone: string | null;
  latitude: number | null;
  longitude: number | null;
  expectedSettingsVersion: number;
  expectedIdentity: {
    name: string;
    address: string | null;
    contactPhone: string | null;
    latitude: number | null;
    longitude: number | null;
  };
};

export type WeeklyHoursExpectedRow = {
  serviceKind: ShopHoursServiceKind;
  dayOfWeek: number;
  opensLocal: string;
  closesLocal: string;
  active: boolean;
};

export type ShopWeeklyHoursUpsertInput = {
  publishRestaurant?: true;
  shopId: string;
  hoursId: string | null;
  serviceKind: ShopHoursServiceKind;
  dayOfWeek: number;
  opensLocal: string;
  closesLocal: string;
  active: boolean;
  expectedSettingsVersion: number;
  expectedRow: WeeklyHoursExpectedRow | null;
};

export type SpecialHoursExpectedRow = {
  serviceDate: string;
  serviceKind: ShopHoursServiceKind;
  closed: boolean;
  opensLocal: string | null;
  closesLocal: string | null;
  note: string | null;
};

export type ShopSpecialHoursUpsertInput = {
  publishRestaurant?: true;
  shopId: string;
  hoursId: string | null;
  serviceDate: string;
  serviceKind: ShopHoursServiceKind;
  closed: boolean;
  opensLocal: string | null;
  closesLocal: string | null;
  note: string | null;
  active: boolean;
  expectedSettingsVersion: number;
  expectedRow: SpecialHoursExpectedRow | null;
};

export type ReasonCodeWriteInput = {
  shopId: string;
  reasonCodeId: string | null;
  key: string;
  family: AdminReasonFamily;
  label: string;
  active: boolean;
  expectedVersion: number | null;
};

export type OrderTypeCreateInput = {
  shopId: string;
  name: string;
  behavior: AdminOrderTypeConfiguration['behavior'];
  active: boolean;
  sortOrder: number;
  expectedSettingsVersion: number;
  commandId: string;
};

export type OrderTypeEditInput = {
  shopId: string;
  orderTypeId: string;
  name: string;
  behavior: AdminOrderTypeConfiguration['behavior'];
  active: boolean;
  sortOrder: number;
  expectedSettingsVersion: number;
  expectedEditVersion: number;
};

export type PaymentMethodCreateInput = {
  shopId: string;
  /** Requester reauthentication only: never persisted in approval command. */
  requesterPin?: string;
  displayName: string;
  logicType: AdminPaymentMethodDetail['logicType'];
  active: boolean;
  sortOrder: number;
  channel: PaymentMethodChannel;
  requiresReference: boolean;
  manualConfirmationRequired: boolean;
  /** Snapshot policy, enforced by the trusted refund path on future payments. */
  refundAllowed: boolean;
  expectedSettingsVersion: number;
  commandId: string;
};

export type PaymentMethodEditInput = {
  shopId: string;
  /** Only passed for optional second-person approval requester reauthentication. */
  requesterPin?: string;
  paymentMethodId: string;
  displayName: string;
  active: boolean;
  sortOrder: number;
  channel: PaymentMethodChannel;
  requiresReference: boolean;
  manualConfirmationRequired: boolean;
  /** Trusted payment snapshots enforce this policy for future payments; history is immutable. */
  refundAllowed: boolean;
  expectedSettingsVersion: number;
  expectedEditVersion: number;
};

export type SettingsCommand =
  | ({ type: 'settings.publish' } & {
      shopId: string;
      expectedSettingsVersion: number;
      requesterPin?: string;
    })
  | {
      type: 'shop.public-delivery-release.update';
      shopId: string;
      enabled: boolean;
      expectedVersion: number;
    }
  | ({ type: 'shop.operational-state.update' } & ShopOperationalStateUpdateInput)
  | ({ type: 'shop.lifecycle.update' } & ShopLifecycleUpdateInput)
  | ({ type: 'shop.identity.update' } & ShopIdentityUpdateInput)
  | ({ type: 'shop.weekly-hours.upsert' } & ShopWeeklyHoursUpsertInput)
  | ({ type: 'shop.special-hours.upsert' } & ShopSpecialHoursUpsertInput)
  | ({ type: 'shop.delete-or-archive' } & { shopId: string })
  | ({ type: 'setting.default.upsert' } & SettingWriteInput)
  | ({ type: 'setting.override.upsert' } & SettingWriteInput)
  | ({ type: 'setting.override.restore' } & SettingRestoreInput)
  | ({ type: 'reason-code.upsert' } & ReasonCodeWriteInput)
  | ({ type: 'order-type.create' } & OrderTypeCreateInput)
  | ({ type: 'order-type.update' } & OrderTypeEditInput)
  | ({ type: 'payment-method.create' } & PaymentMethodCreateInput)
  | ({ type: 'payment-method.update' } & PaymentMethodEditInput);

/** Narrow live/edited restaurant control projection; absence of publication is explicit. */
export type RestaurantControlWorkspace = Pick<
  AdminSettingsWorkspace,
  'shop' | 'settingsVersion' | 'weeklyHours' | 'specialHours'
> & {
  publishedRestaurant: {
    name: string | null;
    address: string | null;
    contactPhone: string | null;
    weeklyHours: AdminWeeklyHoursConfiguration[];
    specialHours: AdminSpecialHoursConfiguration[];
  } | null;
};
