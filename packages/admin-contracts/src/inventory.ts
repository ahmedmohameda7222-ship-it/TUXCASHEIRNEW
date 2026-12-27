export interface InventoryBalance {
  readonly onHandMicros: number;
  readonly reservedMicros: number;
  readonly availableMicros: number;
}

export interface RecipeCostIngredient {
  readonly inventoryItemId: string;
  readonly quantityMicros: number;
  readonly unitCostMinor: number;
  readonly costMinor: number;
}

export interface RecipeCost {
  readonly totalMinor: number;
  readonly ingredients: readonly RecipeCostIngredient[];
}

export type AdminInventoryReasonFamily = 'WASTE' | 'STOCK_ADJUSTMENT';

export interface AdminInventoryReasonCode {
  readonly id: string;
  readonly key: string;
  readonly family: AdminInventoryReasonFamily;
  readonly label: string;
}

export interface AdminInventoryMovement {
  readonly id: string;
  readonly movementType: string;
  readonly quantityDeltaMicros: number;
  readonly reservedDeltaMicros: number;
  readonly reasonLabel: string | null;
  readonly createdAt: string;
}

export interface AdminInventoryItemHistory {
  readonly inventoryItemId: string;
  readonly history: readonly AdminInventoryMovement[];
}

export interface AdminInventoryItem extends InventoryBalance {
  readonly id: string;
  readonly name: string;
  readonly unitLabel: string;
  readonly trackingMode: string;
  readonly active: boolean;
  readonly definitionVersion: number;
  readonly lowStockThresholdMicros: number | null;
  readonly conversions: readonly AdminInventoryUnitConversion[];
  readonly weightedUnitCostMinor: number | null;
  /** Optional for older servers; only true enables one-time opening entry. */
  readonly openingStockEligible?: boolean;
  readonly history: readonly AdminInventoryMovement[];
}

export interface AdminInventoryUnitConversion {
  readonly id: string;
  readonly inventoryItemId: string;
  readonly purchaseUnitLabel: string;
  readonly baseMicrosPerPurchaseUnit: number;
  readonly active: boolean;
  readonly definitionVersion: number;
}

export type InventoryDefinitionAction =
  | 'item.create'
  | 'item.opening-stock'
  | 'item.update'
  | 'item.delete'
  | 'item.archive'
  | 'item.restore'
  | 'conversion.create'
  | 'conversion.update'
  | 'conversion.archive'
  | 'conversion.restore';

export type AdminInventoryDefinitionCommand = {
  readonly type: InventoryDefinitionAction;
  readonly shopId: string;
  readonly entityId: string | null;
  readonly expectedVersion: number | null;
  readonly payload: Record<string, unknown>;
  readonly commandId: string;
};

export interface AdminInventoryTransferLine {
  readonly inventoryItemId: string;
  readonly itemName: string;
  readonly unitLabel: string;
  readonly quantityMicros: number;
}

export interface AdminInventoryTransfer {
  readonly id: string;
  readonly sourceShopId: string;
  readonly destinationShopId: string;
  readonly status: 'SENT' | 'RECEIVED' | 'CANCELLED';
  readonly sentAt: string;
  readonly receivedAt: string | null;
  readonly lines: readonly AdminInventoryTransferLine[];
}

export interface AdminInventoryReorderSuggestion {
  readonly inventoryItemId: string;
  readonly itemName: string;
  readonly unitLabel: string;
  readonly availableMicros: number;
  readonly incomingMicros: number;
  readonly parLevelMicros: number;
  readonly reorderPointMicros: number;
  readonly lowStockThresholdMicros?: number | null;
  readonly suggestedOrderMicros: number;
  readonly preferredSupplierId: string | null;
  readonly preferredSupplierName?: string | null;
  readonly preferredPurchaseUnit: string | null;
  readonly leadTimeDays: number;
  readonly minimumOrderMicros: number | null;
  readonly orderMultipleMicros: number | null;
  readonly version: number;
}

export interface AdminInventoryVariance {
  readonly inventoryItemId: string;
  readonly itemName: string;
  readonly unitLabel: string;
  readonly actualUsageMicros: number;
  readonly theoreticalUsageMicros: number;
  readonly varianceMicros: number;
  readonly variancePercent: number | null;
}

export interface AdminInventoryMarginContributor {
  readonly inventoryItemId: string;
  readonly itemName: string;
  readonly costMinor: number;
}

export interface AdminInventoryMarginAlert {
  readonly productId: string;
  readonly productName: string;
  readonly productPriceMinor: number;
  readonly recipeCostMinor: number;
  readonly foodCostPercent: number;
  readonly targetFoodCostPercent: number;
  readonly alertThresholdPercent: number;
  readonly alert: boolean;
  readonly largestContributor: AdminInventoryMarginContributor | null;
}

export interface AdminInventoryIntelligence {
  readonly periodLabel: string;
  readonly reorderSuggestions: readonly AdminInventoryReorderSuggestion[];
  readonly variances: readonly AdminInventoryVariance[];
  readonly marginAlerts: readonly AdminInventoryMarginAlert[];
}

export interface AdminInventoryDirectory {
  readonly shopId: string;
  readonly items: readonly AdminInventoryItem[];
  readonly reasonCodes: readonly AdminInventoryReasonCode[];
}

export interface AdminInventoryWorkspace extends AdminInventoryDirectory {
  readonly shops?: readonly { id: string; name: string }[];
  readonly transfers: readonly AdminInventoryTransfer[];
  readonly intelligence: AdminInventoryIntelligence;
}

export interface AdminStocktakeSnapshotLine {
  readonly inventoryItemId: string;
  readonly snapshotOnHandMicros: number;
  readonly snapshotReservedMicros: number;
  readonly unitCostMinor: number | null;
}

export interface AdminStocktakeSnapshot {
  readonly stocktakeId: string;
  readonly lines: readonly AdminStocktakeSnapshotLine[];
}

export interface AdminStocktakeDraftSession {
  readonly stocktakeId: string;
  readonly shopId: string;
  readonly status: 'DRAFT' | 'POSTED' | 'CANCELLED';
  readonly startedAt: string;
  readonly postedAt: string | null;
  readonly cancelledAt: string | null;
  readonly draftRevision: number;
  readonly stale: boolean;
  readonly lines: readonly (AdminStocktakeSnapshotLine & {
    readonly actualCountMicros: number | null;
  })[];
}

export interface AdminStocktakeSessions {
  readonly ok: true;
  readonly sessions: readonly AdminStocktakeDraftSession[];
}

/** New clients supply the written reason. Older clients may still use a configured code. */
export type AdminInventoryReasonInput =
  | { readonly reason: string; readonly reasonCodeId?: never }
  | { readonly reasonCodeId: string; readonly reason?: never };

export type AdminInventoryCommand =
  | AdminInventoryDefinitionCommand
  | ({
      readonly type: 'adjust';
      readonly shopId: string;
      readonly inventoryItemId: string;
      readonly quantityDeltaMicros: number;
      readonly note: string | null;
      /** Old clients may still send false; new negative overrides are not supported. */
      readonly emergencyNegativeOverride?: false;
      readonly requesterPin?: string;
      readonly commandId: string;
    } & AdminInventoryReasonInput)
  | ({
      readonly type: 'waste';
      readonly shopId: string;
      readonly inventoryItemId: string;
      readonly quantityMicros: number;
      readonly note: string | null;
      /** Old clients may still send false; new negative overrides are not supported. */
      readonly emergencyNegativeOverride?: false;
      readonly requesterPin?: string;
      readonly commandId: string;
    } & AdminInventoryReasonInput)
  | {
      readonly type: 'stocktake.begin';
      readonly shopId: string;
      readonly inventoryItemIds: readonly string[];
      readonly commandId: string;
    }
  | {
      readonly type: 'stocktake.save';
      readonly shopId: string;
      readonly stocktakeId: string;
      readonly expectedRevision: number;
      readonly lines: readonly {
        readonly inventoryItemId: string;
        readonly actualCountMicros: number | null;
      }[];
      readonly commandId: string;
    }
  | {
      readonly type: 'stocktake.cancel';
      readonly shopId: string;
      readonly stocktakeId: string;
      readonly commandId: string;
    }
  | {
      readonly type: 'stocktake.post';
      readonly shopId: string;
      readonly stocktakeId: string;
      readonly lines: readonly {
        readonly inventoryItemId: string;
        readonly actualCountMicros: number;
      }[];
      readonly commandId: string;
    }
  | {
      readonly type: 'transfer.send';
      readonly shopId: string;
      readonly destinationShopId: string;
      readonly lines: readonly {
        readonly inventoryItemId: string;
        readonly quantityMicros: number;
      }[];
      readonly commandId: string;
    }
  | {
      readonly type: 'replenishment.update';
      readonly shopId: string;
      readonly inventoryItemId: string;
      readonly expectedVersion: number;
      readonly parLevelMicros: number;
      readonly reorderPointMicros: number;
      readonly preferredPurchaseUnit: string | null;
      readonly leadTimeDays: number;
      readonly minimumOrderMicros: number | null;
      readonly orderMultipleMicros: number | null;
    }
  | {
      readonly type: 'transfer.receive' | 'transfer.cancel';
      readonly shopId: string;
      readonly transferId: string;
      readonly commandId: string;
    };

export type AdminInventoryCommandResult =
  | {
      readonly ok: true;
      readonly idempotentReplay?: boolean;
      readonly movementId?: string;
      readonly state?: 'PENDING_APPROVAL';
      readonly approvalRequestId?: string;
      readonly stocktakeId?: string;
      readonly draftRevision?: number;
      readonly lines?: readonly AdminStocktakeSnapshotLine[];
      readonly transferId?: string;
      readonly entityId?: string;
      readonly version?: number;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly inventoryItemId?: string;
      readonly availableMicros?: number;
      readonly currentVersion?: number;
    };
