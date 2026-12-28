# Multi-device staged online order and delivery authority

Scope: dormant implementation slice B on exact 103 authority and separately
verified customer overlay (modern delivery 046, legacy fence 080). No new
public endpoint, grant, capability, provider or delivery enablement.

## Typed primary executor integration

- `OperationsOrdersService.executeVerifiedPrimaryOnlineAcceptance(command, canonicalClaim)`.
  The command is `ACCEPT_ONLINE_ORDER` with exact `{requestId,
processingOrderId}`, null expected order revision, positive exact config
  version. The claim is the authenticated primary's own canonical v3
  processing reservation, not the mobile command's content. The primary
  derives fulfillment, immutable original fee/receipt label and requested
  payment intent. No payment is collected at acceptance. The existing
  transaction commits the order, inventory reservation and outbox/journal
  together. Rewards are explicitly unsupported by this staged action.
- `OperationsOrdersBoardService.executeVerifiedPrimaryDeliveryTransition`.
  Only a modern online Delivery order is eligible. Dispatch/Done input is
  `{orderId}`; cancel input is `{orderId, reasonCodeId, foodPrepared, note}`;
  return input is `{orderId, reasonCodeId, note}`. Exact revision + config,
  valid broker or primary actor, current open day and published reason code.
  This reuses the same existing operational transaction methods. Done requires
  dispatched and unpaid, uses immutable requested tender and current payment
  eligibility. No arbitrary payment override or redo through this staged
  action. Return preserves historical paid tender and compensates recognition;
  failed uncollected return does not fabricate payment. Pickup Ready stays in
  the existing staged Ready authority.

Core integration must add `ACCEPT_ONLINE_ORDER` → `ORDER_PLACED` to the
command parser/admission/journal/ack mappings, primary/secondary handlers and
strict pending command discriminator. The acceptance command uses no POS
draft or POS sequence. Any secondary transition must be enqueued only after
its exact canonical state validation, and its actual primary command must
have the matching broker identity and receipt. The new SQL materializer
`private.tux_ops_materialize_managed_delivery_v1` is private and not routed;
the server must derive the exact canonical materialization plan and digest
from a validated envelope, never accept a caller's arbitrary SQL mutation
plan. It binds the epoch, event actor, order/revision, predecessor, canonical
claim/item/quote/intent, configured reason and historical tender. LOCAL
receipts use `private.operations_multidevice_local_delivery_receipts`, while
SECONDARY uses the existing broker command table and receipt ack. The shared
command identity registry must register these LOCAL identities.

## Explicitly unresolved release gates

The private rejection function `private.tux_ops_reject_managed_online_v1`
uses V2 reason-aware canonical rejection, returns an immutable exact outcome
and creates no fake order/journal/tender. The SQLite v33 standalone
`primaryOnlineRejection.ts` schema persists the primary's intent before send.
PENDING and ACKNOWLEDGED tombstones fence every local ONLINE insert/update by
request or reserved-order identity, and unresolved PENDING blocks both
CLOSE_PREPARING and FENCED. The same command survives restart without
reconstructing a claim. Only exact authenticated proof changes PENDING;
HTTP failure is never proof. Explicit recovery via
`private.tux_ops_reconcile_managed_online_rejection_v1` serializes under the
same database lock and persists NOT_APPLIED only if the authoritative request
is still PENDING/PROCESSING, with its exact writer-owned reservation and no
accepted order or queued/claimed acceptance. A delayed original submission
then returns the immutable NOT_APPLIED outcome instead of changing status.
A new user action may proceed after this proof, while the old command is never
resubmitted. A permanently confirmed rejection cannot be accepted later.

Integrate SQLite migration v33 and three narrow internal database wrappers
(the shared core owner controls these files):

```ts
import {
  PRIMARY_ONLINE_REJECTION_SCHEMA,
  prepareManagedOnlineRejection,
  resolveManagedOnlineRejection,
  readPendingManagedOnlineRejections,
} from './primaryOnlineRejection';
// migrations.ts, append version 33 after 31/32:
// { version: 33, name: 'durable_online_rejection_intents', sql: PRIMARY_ONLINE_REJECTION_SCHEMA }
// Inside SqliteOperationsDatabase (methods are internal):
// prepareManagedOnlineRejection(intent, canonicalClaim, now) {
//   return this.transaction(async () => prepareManagedOnlineRejection(this.#database, intent, canonicalClaim, now));
// }
// resolveManagedOnlineRejection(intent, authenticatedProof) {
//   return this.transaction(async () => resolveManagedOnlineRejection(this.#database, intent, authenticatedProof));
// }
// readPendingManagedOnlineRejections(scope) {
//   return this.transaction(async () => readPendingManagedOnlineRejections(this.#database, scope));
// }
```

The existing V2 rejection RPC preserves ordinary unmanaged behavior, but
during any managed capability on an open day it checks a private, exact
transaction xid8 authority (including command and worker) rather than a
caller-controlled GUC. Even a revoked managed capability does not restore
legacy direct reject. No secondary direct rejection or new route is enabled:
the primary executor must use the durable helpers, route only the verified
server result, and explicitly reconcile unresolved PENDING, not discard it.
The shared server command identity registry must register rejection outcome
identities; the transient xid8 scope is never a durable command receipt.

The staged materializer currently checks exact live configuration version
before first ingestion. A stale local offline event must remain preserved for
controlled recovery; do not silently reprice/settle or discard it. Exact
already-acknowledged replay is independent of later configuration changes.
This requires full combined native runner and real interruption/admission
checks before exposing any new handler.

## Evidence

Actual SQLite lifecycle fixture `managedDeliveryCommands.sqlite.test.ts`
uses real services and database: modern split delivery with disabled/changed
zone retains old quoted fee, exact concurrent replay, zero premature tender,
dispatched settlement, historical returned tender, uncollected returned
delivery, cancellation release, actor, stock and expense counts. Strict
parser tests reject arbitrary tender/extra IDs/reason input.

Native PostgreSQL `scripts/operations-multidevice-delivery-postgres.sql`
runs real managed LOCAL materializer in a rollback-only database with the
latest customer overlay and 103 stage. It checks canonical saved-address
quote, tampered address denial, dispatch, exact split, partial/forbidden
collection rollback, actual finance recognition, returned compensation,
tracking, historical payments, rejection reason and replay. Native SQL
fixture is not a public provider or client release test.

Follow-up rejection proof: actual native SQLite restart/late-order tests
prove pending and confirmed tombstones, wrong/cross proof denial, exact
resolution replay, definitive NOT_APPLIED release, no synthetic receipt, and
End Day blocker. An actual managed service attempts stale V3 acceptance on
the same prepared and confirmed request; both roll back order/stock/outbox.
Native PostgreSQL validates private xid8 scope (forged GUC rejected), direct
legacy modern rejection blocked in managed mode, exact NOT_APPLIED recovery,
late original rejection retry does not mutate, changed/cross/accepted request
recovery denied and new explicit reject after verified no-change works. The
original 080 compatibility SQL fixture remains passing for unmanaged mode.
