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
uses the modern V2 reason-aware canonical rejection, returns an immutable
exact outcome in `private.operations_multidevice_online_rejection_outcomes`
and creates no fake order/journal/tender. It MUST NOT be routed yet: primary
must first persist a durable rejection-intent fence, preventing a concurrent
or later stale cached acceptance after an ambiguous reject ACK or restart.
Secondary must not reject directly in the cloud while the primary can hold
an offline accepted order. This is a separate authoritative no-order command
and not an outbox event. Attach its identity to the shared command registry.
Keep new admissions unavailable until these integration requirements hold.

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
