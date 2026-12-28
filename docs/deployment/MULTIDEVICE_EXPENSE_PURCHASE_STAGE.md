# Managed primary expense and purchase stage (not activated)

Exact 103 stage base `cabab860eb64b5e28dce1014caaafc2ecac336af`. New files only;
server migration 20261228110000. No live database, production, gateway, shared
materializer, or browser mutation path was changed.

## Manual expenses

`packages/application/src/primaryExpenseCommand.ts` exports
`executeVerifiedPrimaryExpense(database, command, runtime)`. The internal native
caller supplies the authenticated writer epoch and an anchored native monotonic
`verifiedNow` (the runtime must not trust the renderer clock). Expense mutations
are LOCAL primary only. `RECORD_EXPENSE` uses the command UUID as the expense ID
and input `{description,amountMinor,paidFrom,note}`, revision null. EDIT adds
`expenseId,expectedExpenseRevision`; DELETE uses those two fields only. For EDIT
and DELETE the shared `expectedOrderRevision` field must match the expense
revision; config revision is null. Uses genuine domain create/edit/delete,
current active attendance, and the same atomic SQLite fact/audit/outbox/receipt
transaction. Existing exact replay is returned without re-reading clock or
re-mutating money. CASH versus OTHER and soft-delete totals retain existing
expense semantics; no new balance/account effect is invented.

Transport first pending typed local journal predecessor through
`private.tux_ops_materialize_local_expense_v1(auth,device,day,epoch,commandId,kind,input,envelope,payloadDigest,plan)`.
The private function rederives the exact expense row and one-mutation plan,
validates worker/day/time, immutable prior snapshot and exact event revision,
requires sequential predecessor, sets only exact managed receipt context, invokes
existing materializer, registers journal receipt and immutable command identity.
Do not bypass the generic typed journal queue or older/quarantined events.

## Purchases: online authority, not offline accounting

The existing genuine purchase service is server-owned; no local purchase facts,
supplier accounting repository or purchase outbox event exists. Do not repurpose
stock movement commands or claim local purchase completion when offline.
`prepareVerifiedPrimaryPurchase(value,scope,workspace)` uses the existing
fully-paid Operations parser and the exact selected canonical unit factor,
valid supplier and same day. `PrimaryPurchaseIntentStore` persists offline draft
in the same SQLite file before submission. Install
`PRIMARY_PURCHASE_INTENT_SCHEMA` as SQLite migration v32, and export the new store
only for native main-process use. Exact `bindForSubmission` requires current
worker and all local outbox work drained, saves current journal highwater/digest,
and returns the same binding on retries. Unsubmitted DRAFT may be explicitly
discarded; submitted attempts cannot be discarded (even on timeout). Local
triggers block new managed commands and closing while a submitted intent is
unconfirmed or canonical convergence is pending. A verified typed negative
receipt retires only that specific command, preserving the original draft and
rejection; corrected input needs a new UUID. Generic HTTP failure is not proof.

Private server entry point:
`private.tux_ops_record_primary_purchase_v1(auth,device,day,epoch,commandId,workerId,workerSessionId,journalHighwater,journalDigest,input,expectedUnitFactors)`.
Input is the same fully-paid purchase input including commandId; expected unit
factors are `{inventoryItemId,factorMicros}` rows. The server verifies exact
writer/active attendance, complete journal, scope, command identity, versions
and current canonical unit factor, and calls the existing direct purchase engine
(no fake local stock, supplier debt or cash debit). Receipt is immutable
`SERVER_COMMITTED_NEEDS_SYNC` (purchase ID, exact movement IDs and amount), or
immutable `SERVER_REJECTED` (stable code and original binding); exact retry is
safe even when reply was lost. Cash is recognized only by the genuine account
mapping; OTHER is not cash; worker credit remains prohibited. Old worker direct
purchase mutation on a managed day is fenced without changing Owner/Admin path.

Set only the verified narrow transaction context `tux.managed_purchase_context`
JSON `{shopId,dayId,epoch,deviceId,workerId,commandId}`. The prepared-day fence must
remain effective until actual activation; do not broadly disable it. The
private command identity registry must register all three tables after 104:
`operations_multidevice_local_expense_receipts`,
`operations_multidevice_purchase_receipts`,
`operations_multidevice_purchase_rejections` (each has `command_kind`).

## Canonical convergence prerequisite

After authenticated server receipt, use the existing inventory feed and exact
purchase payment projection; local store does not synthesize imported facts.
`prepareSyncProof` verifies the actual imported purchase movement IDs and computes
stock digest from the retained original opening proof and canonical SQLite
inventory records, plus actual canonical day purchase projection. Existing
managed-day SQLite stock trigger still requires a narrow *canonical feed import*
authorization for same-day remote movement; this is a prerequisite for wiring
this feature, not a bypass implemented here. A missing import fails closed.
Keep the original opening/hydration intent available. The private
`private.tux_ops_ack_primary_purchase_sync_v1(auth,device,day,epoch,commandId,proof)`
compares actual published stock baseline and actual purchase totals to local
proof, stores exact accepted proofs append-only, returns SYNC_CONFIRMED or
SYNC_REQUIRED. Lost ACK must retry exact old proof. Only authenticated definite
SYNC_REQUIRED may recompute a fresh actual canonical proof and archive the old
one; no overwrite of uncertain evidence. Local confirmSync accepts only exact
server ACK for a durable pending proof; server writer-state close trigger also
blocks pending purchase receipt without sync proof. No public activation or
claim that end-to-end Windows purchase is wired yet.

## Isolated acceptance

Native SQLite tests: `primaryExpenseCommand.sqlite.test.ts`,
`primaryPurchaseIntentStore.test.ts`, `primaryPurchaseCommand.test.ts`.
Native PG fixture `scripts/operations-multidevice-expense-purchase-postgres.sql`
exercises real canonical private functions (synthetic data, rolled back);
append the fixture invocation to the combined business-day SQL runner.
The primary purchase store must be integrated with authenticated native
transport, canonical inventory import and reconciliation before production use.
