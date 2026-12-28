export { OperationsBulkStockService } from './bulkStock';
export type {
  AddBulkStockInput,
  BulkStockBoard,
  BulkStockBoardItem,
  BulkStockBoardResult,
  OperationsStockAlert,
  OperationsStockAlerts,
  OperationsStockAlertsResult,
  BulkStockMovementInput,
  BulkStockMutation,
  BulkStockMutationResult,
  BulkStockRuntime,
  UndoBulkStockInput,
} from './bulkStock';
export { ApplicationCommandCoordinator } from './commandCoordinator';
export { OperationsConfigurationSyncService } from './configurationSync';
export type {
  ConfigurationApplicationResult,
  InboundConfigurationProvider,
} from './configurationSync';
export { CoordinatedOperationsSessionService } from './coordinatedSession';
export { OperationsEndDayService, cacheVerifiedPurchaseProjection } from './endDay';
export type {
  EndDayCloseResult,
  EndDayCloseResultValue,
  EndDayCashVarianceReason,
  EndDayGate,
  EndDayGateResult,
  EndDayPaymentMethod,
  EndDayPreview,
  EndDayPreviewLine,
  EndDayPreviewResult,
  EndDayRuntime,
  EndDayPurchasePaymentsProvider,
  EndDayCanonicalVerifier,
  EndDayPurchaseProjection,
  EndDayVarianceInput,
} from './endDay';
export type { ApplicationError, ApplicationErrorCode } from './errors';
export { OperationsExpensesService } from './expenses';
export type {
  EditManualExpenseInput,
  ExpenseMutationResult,
  ExpensesLedger,
  ExpensesLedgerResult,
  ExpensesRuntime,
  ManualExpenseInput,
} from './expenses';
export { OperationsOnlineOrderAcceptanceService } from './onlineOrderAcceptance';
export type {
  OnlineOrderAcceptanceConfirmation,
  OnlineOrderAcceptanceDraftInput,
} from './onlineOrderAcceptance';
export { OperationsOnlineOrderInboxService } from './onlineOrderInbox';
export type {
  OnlineOrderInboxRemoteGateway,
  OnlineOrderInboxSnapshot,
  OnlineOrderInboxSyncState,
} from './onlineOrderInbox';
export {
  parseRejectedOnlineOrderSnapshot,
  REJECTED_ONLINE_ORDER_LIMIT,
} from './rejectedOnlineOrders';
export type {
  RejectedOnlineOrderRequest,
  RejectedOnlineOrderSnapshot,
} from './rejectedOnlineOrders';
export { OnlineOrderMutationLock, onlineOrderMutationLock } from './onlineOrderMutationLock';
export { unavailableOrderPrinter } from './orderPrinter';
export { unavailableOrderRewardAuthority } from './orderRewards';
export type {
  OrderRewardAuthority,
  OrderRewardAuthorityError,
  OrderRewardAuthorityErrorCode,
  OrderRewardClaimInput,
  OrderRewardReservation,
  OrderRewardReservationInput,
  OrderRewardReservationResult,
} from './orderRewards';
export {
  DEFAULT_RECEIPT_PRINTER_CONFIGURATION,
  parseReceiptPrinterConfiguration,
} from './printerConfiguration';
export type { ReceiptPaperWidthMm, ReceiptPrinterConfiguration } from './printerConfiguration';
export type { OrderPrintAttempt, OrderPrinter } from './orderPrinter';
export {
  createEmptyOrderDraft,
  OperationsOrdersService,
  type VerifiedPrimaryPosPlacement,
  VerifiedPrimaryPosRejectedError,
  type ManagedPosRejectionReason,
  type VerifiedPrimaryPosOutcome,
} from './orders';
export { OperationsOrdersBoardService } from './ordersBoard';
export type {
  CancelOrderInput,
  OrderTransitionResult,
  OrdersBoardResult,
  OrdersBoardRuntime,
  OrdersBoardSnapshot,
  ReturnDeliveryInput,
  VerifiedPrimaryReadyCommand,
  VerifiedPrimaryDoneCommand,
  VerifiedPrimaryLocalPosDoneCommand,
  PrimaryReadyCommandOutcome,
} from './ordersBoard';
export type {
  OrderPlacement,
  OrderPlacementError,
  OrderPlacementResult,
  OrdersCustomerPrefill,
  OrdersRuntime,
  OrdersWorkspace,
  OrdersWorkspaceResult,
  ParkedOrderSummary,
} from './orders';
export { err, ok } from './result';
export type { Result } from './result';
export { greetingForHour, OperationsSessionService } from './session';
export type {
  OperationsSessionResult,
  OperationsSessionState,
  OperatorSummary,
  PinVerifier,
  SessionRuntime,
} from './session';
export { OperationsWorkerAuthenticationService } from './workerAuthentication';
export type {
  AuthoritativeWorkerAuthenticationResult,
  AuthoritativeWorkerAuthenticator,
  WorkerAuthenticationLocalSession,
  WorkerCredentialStore,
} from './workerAuthentication';
export {
  WhatsAppRemoteError,
  inboxOverlapCursor,
  mergeInboxChanges,
  WHATSAPP_FULL_REBASE_MS,
} from './whatsappRemote';
export {
  loadWhatsAppInboxPages,
  parseWhatsAppInboxSnapshot,
  parseWhatsAppMessage,
  parseWhatsAppMessagingTarget,
  throwWhatsAppHttpError,
} from './whatsappWire';
export type {
  WhatsAppInboxOrderLink,
  WhatsAppInboxSnapshot,
  WhatsAppMediaAccess,
  WhatsAppOutboundBinary,
  WhatsAppOutboundBinaryKind,
  WhatsAppRemoteErrorCode,
  WhatsAppRemoteGateway,
} from './whatsappRemote';
export {
  WorkerMenuLayoutConflictError,
  WorkerMenuLayoutRetryController,
  WorkerMenuLayoutService,
  workerMenuLayoutUpdateFromFlatProductOrder,
} from './workerMenuLayout';
export type {
  RemoteWorkerMenuLayout,
  WorkerMenuLayoutCatalogProvider,
  WorkerMenuLayoutRemoteGateway,
  WorkerMenuLayoutRetryOptions,
  WorkerMenuLayoutSyncIdentity,
  WorkerMenuLayoutSyncTarget,
} from './workerMenuLayout';
export {
  WorkerUiPreferencesRetryController,
  WorkerUiPreferencesService,
} from './workerUiPreferences';
export type {
  RemoteWorkerUiPreferences,
  WorkerUiMenuLayoutUpdate,
  WorkerUiPreferencesRemoteGateway,
  WorkerUiPreferencesRetryOptions,
  WorkerUiPreferencesSyncIdentity,
  WorkerUiPreferencesSyncTarget,
} from './workerUiPreferences';
export { OperationsWhatsAppService } from './whatsapp';
export { OperationsWhatsAppMessagingService } from './whatsappMessaging';
export type { WhatsAppSessionStateSource } from './whatsapp';
export type {
  WhatsAppActiveOrderSummary,
  WhatsAppCustomerContext,
  WhatsAppCustomerOrderContext,
  WhatsAppOrderContextSessionSource,
} from './whatsappOrderContext';
export { resolveWhatsAppCustomerOrderContext } from './whatsappOrderContext';

export * from './operationsPurchases';

export {
  assertSafeOfflineDay,
  CanonicalTransportUnavailableError,
  CanonicalConfigurationPendingError,
  CanonicalPendingEventsError,
  CanonicalSnapshotIncompleteError,
  fetchCanonicalResponse,
  parseCanonicalDayState,
  reconcileCanonicalDayRecovery,
  type CanonicalBusinessDayRecoveryState,
  type CanonicalDayRecoverySnapshot,
} from './canonicalDayRecovery';
export {
  readPreviousDeliveryContact,
  previousDeliveryContactFromVerifiedOrders,
} from './previousDeliveryContact';


export {
  createManagedClockAnchor,
  managedClockDecision,
  type NativeClockSample,
  type ManagedClockAnchor,
  type ManagedClockDecision,
} from './managedPrimaryClock';

export {
  parseManagedDeliveryInput,
  parseManagedOnlineAcceptanceInput,
  type ManagedDeliveryCommand,
  type ManagedOnlineAcceptanceCommand,
  type ManagedDeliveryKind,
} from './managedDeliveryCommands';
