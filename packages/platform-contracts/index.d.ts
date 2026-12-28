import type {
  OperationsBulkStockService,
  OperationsPurchasesService,
  OperationsEndDayService,
  OperationsExpensesService,
  OperationsOnlineOrderAcceptanceService,
  OperationsOnlineOrderInboxService,
  RejectedOnlineOrderSnapshot,
  OperationsOrdersBoardService,
  OperationsOrdersService,
  OperationsSessionResult,
  OperationsWhatsAppService,
} from '@tux/application';
import type {
  CategoryAlignment,
  Instant,
  MenuCategoryId,
  ProductId,
  ProductOrderByCategory,
  SystemAccentColor,
  WorkerMenuLayout,
  WorkerUiPreferences,
} from '@tux/domain';

type TuxSyncDiagnostics = {
  readonly pendingCount?: number;
  readonly lastSuccessfulDeliveryAt?: Instant | null;
  readonly lastError?: string | null;
  readonly nextRetryAt?: Instant | null;
};

export type TuxSyncHealthSnapshot = (
  | {
      readonly state: 'LOCAL_ONLY';
      readonly label: 'Local only';
      readonly remoteConfigured: false;
      readonly attentionRequired: false;
    }
  | {
      readonly state: 'OFFLINE';
      readonly label: 'Offline';
      readonly remoteConfigured: true;
      readonly attentionRequired: false;
    }
  | {
      readonly state: 'SYNC_PENDING';
      readonly label: 'Sync pending';
      readonly remoteConfigured: true;
      readonly attentionRequired: false;
    }
  | {
      readonly state: 'SYNCING';
      readonly label: 'Syncing';
      readonly remoteConfigured: true;
      readonly attentionRequired: false;
    }
  | {
      readonly state: 'SYNCED';
      readonly label: 'Synced';
      readonly remoteConfigured: true;
      readonly attentionRequired: false;
    }
  | {
      readonly state: 'SYNC_RETRYING';
      readonly label: 'Sync retrying';
      readonly remoteConfigured: true;
      readonly attentionRequired: false;
    }
  | {
      readonly state: 'SYNC_ISSUE';
      readonly label: 'Sync issue';
      readonly remoteConfigured: true;
      readonly attentionRequired: true;
    }
) &
  TuxSyncDiagnostics;

export type TuxCanonicalChange = {
  readonly shopId: string;
  readonly kind: 'ORDERS' | 'INVENTORY' | 'ONLINE_ORDERS' | 'PURCHASING' | 'WHATSAPP';
};
export interface TuxSyncApi {
  readonly getStatus: () => Promise<TuxSyncHealthSnapshot>;
  readonly subscribeCanonicalChange?: (
    listener: (change: TuxCanonicalChange) => void,
  ) => () => void;
  readonly subscribe: (listener: (snapshot: TuxSyncHealthSnapshot) => void) => () => void;
}

export interface TuxWorkerMenuLayoutApi {
  load(): Promise<WorkerMenuLayout | null>;
  subscribe(listener: (layout: WorkerMenuLayout) => void): () => void;
  updateMenuLayout(input: {
    readonly categoryOrder: readonly MenuCategoryId[];
    readonly categoryAlignment: CategoryAlignment;
    readonly productOrderByCategory: ProductOrderByCategory;
  }): Promise<WorkerMenuLayout>;
  resetMenuLayout(): Promise<void>;
}

// Compatibility surface retained for System Color and rollback safety. New Menu Layout
// consumers should use TuxWorkerMenuLayoutApi; legacy menu methods remain callable.
export interface TuxWorkerUiPreferencesApi {
  load(): Promise<WorkerUiPreferences | null>;
  subscribe(listener: (preferences: WorkerUiPreferences) => void): () => void;
  updateMenuLayout(input: {
    readonly categoryOrder: readonly MenuCategoryId[];
    readonly categoryAlignment: CategoryAlignment;
    readonly productOrder: readonly ProductId[];
  }): Promise<WorkerUiPreferences>;
  updateAccentColor(accentColor: SystemAccentColor | null): Promise<WorkerUiPreferences>;
  resetMenuLayout(): Promise<void>;
}

export type TuxOrdersApi = Pick<
  OperationsOrdersService,
  | 'loadWorkspace'
  | 'startOrderFromCustomerPrefill'
  | 'restoreParkedDraft'
  | 'discardParkedDraft'
  | 'saveDraft'
  | 'findCustomerByPhone'
  | 'reprintOrder'
> & {
  readonly placeOrder: (
    draft: Parameters<OperationsOrdersService['placeOrder']>[0],
    placement?: { readonly source: 'POS'; readonly expectedConfigurationVersion: number },
  ) => ReturnType<OperationsOrdersService['placeOrder']>;
  readonly subscribeCatalogVersion?: (
    listener: (catalog: { shopId: string; version: number }) => void,
  ) => () => void;
};

export type TuxOrdersBoardApi = Pick<
  OperationsOrdersBoardService,
  | 'loadBoard'
  | 'readyForPickup'
  | 'dispatchDelivery'
  | 'markDone'
  | 'undoDone'
  | 'cancelOrder'
  | 'returnDelivery'
>;

export type TuxExpensesApi = Pick<
  OperationsExpensesService,
  'loadLedger' | 'createExpense' | 'editExpense' | 'deleteExpense'
>;

export type TuxBulkStockApi = Pick<
  OperationsBulkStockService,
  'loadBoard' | 'loadStockAlerts' | 'finishOne' | 'addStock' | 'undoMovement'
>;

export type TuxEndDayApi = Pick<
  OperationsEndDayService,
  'beginEndDay' | 'discardDraft' | 'previewReconciliation' | 'closeDay'
>;

export type TuxOnlineOrdersApi = Pick<
  OperationsOnlineOrderInboxService,
  'load' | 'claim' | 'release' | 'reject' | 'subscribe'
> & {
  readonly listRejected: () => Promise<RejectedOnlineOrderSnapshot>;
  readonly accept: (
    requestId: string,
    confirmation: Parameters<OperationsOnlineOrderAcceptanceService['accept']>[1],
  ) => ReturnType<OperationsOnlineOrderAcceptanceService['accept']>;
};

export type TuxWhatsAppApi = Pick<
  OperationsWhatsAppService,
  | 'loadInbox'
  | 'loadConversation'
  | 'resolveCustomerOrderContext'
  | 'resolveMessagingTarget'
  | 'sendTemplate'
  | 'sendText'
  | 'sendMedia'
  | 'sendLocation'
  | 'retryFailedMessage'
  | 'getMediaAccess'
  | 'markUnread'
  | 'archive'
  | 'setFollowUp'
  | 'linkOrder'
  | 'saveDraft'
  | 'getDraft'
> &
  Partial<Pick<OperationsWhatsAppService, 'markRead'>>;

export type TuxPurchasesApi = Pick<OperationsPurchasesService, 'loadWorkspace' | 'recordPurchase'>;

export interface TuxDesktopApi {
  readonly app: {
    readonly getVersion: () => Promise<string>;
  };
  readonly session: {
    readonly getState: () => Promise<OperationsSessionResult>;
    readonly submitPin: (pin: string) => Promise<OperationsSessionResult>;
    readonly signOut: () => Promise<OperationsSessionResult>;
  };
  readonly sync: TuxSyncApi;
  readonly workerMenuLayout: TuxWorkerMenuLayoutApi;
  readonly workerUiPreferences: TuxWorkerUiPreferencesApi;
  readonly orders: TuxOrdersApi;
  readonly ordersBoard: TuxOrdersBoardApi;
  readonly expenses: TuxExpensesApi;
  readonly bulkStock: TuxBulkStockApi;
  readonly purchases: TuxPurchasesApi;
  readonly endDay: TuxEndDayApi;
  readonly onlineOrders: TuxOnlineOrdersApi;
  readonly whatsapp: TuxWhatsAppApi & {
    readonly setNotificationViewState: (input: {
      readonly focusedConversationId: string | null;
    }) => Promise<void>;
  };
}
