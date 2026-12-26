/** A confirmed menu revision may only replace the idle cashier's current workspace. */
export function canAdoptCatalogRevision(input: {
  shopId: string;
  eventShopId: string;
  currentVersion: number;
  incomingVersion: number;
  meaningfulDraft: boolean;
  busy: boolean;
}): boolean {
  return (
    input.shopId === input.eventShopId &&
    Number.isSafeInteger(input.incomingVersion) &&
    input.incomingVersion > input.currentVersion &&
    !input.meaningfulDraft &&
    !input.busy
  );
}
