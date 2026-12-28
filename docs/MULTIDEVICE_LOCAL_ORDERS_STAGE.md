# Staged local primary ordinary Orders parity (124000)

Exact base `749038487f4c49a89a4fe0af560e26b9406d5983`. No production
deployment, public route or capability activation is part of this slice.

## Typed execution and transport

`OperationsOrdersBoardService.executeVerifiedPrimaryLocalOrderTransition`
accepts `ManagedLocalOrderCommand` (defined in
`packages/application/src/managedLocalOrders.ts`). It is LOCAL-only with
the exact writer device identity, null server input digest, current active
attendance, verified open day, exact order revision and configuration:

- READY_FOR_PICKUP: `{orderId}`, null config version, modern active unpaid
  online Pickup only. The existing domain Ready mutation changes customer
  tracking but never collects money.
- MARK_DONE: `{orderId}`, positive config version, modern active **ready**
  online Pickup only. The existing first collection mutation uses the
  immutable customer's requested Cash/Instapay/split, not a supplied amount
  or payment override. Paid POS Done and paid redo remain exclusively the
  existing `executeVerifiedPrimaryLocalPosDone`/099000 path; never replay
  a persisted old local paid Done through a different receipt relation.
- CANCEL_ORDER: exact `{orderId,reasonCodeId,foodPrepared,note}`, positive
  config, active paid POS Pickup/Dine-in or active modern unpaid online
  Pickup. Existing canonical cancellation domain, published reason, stock
  release or waste according to food preparation, retained historical tender.
- UNDO_DONE: `{orderId}`, positive config, paid POS Pickup/Dine-in DONE only.
  Existing 8-second domain window, exact historical payments and reservation
  reversal. Subsequent paid redo uses existing POS Done route.

No local POS Delivery is introduced by this slice: managed POS placement
still deliberately limits its fulfillment types. No online settled
undo/redo or arbitrary payment-method reassignment is silently enabled.
The existing B Delivery lifecycle remains separate and unchanged.

Private PostgreSQL materializer:
`private.tux_ops_materialize_local_order_transition_v1(uuid,uuid,uuid,bigint,uuid,text,jsonb,int,bigint,jsonb,text,jsonb)`.
Its private receipt table `operations_multidevice_local_order_transition_receipts`
attaches the existing 104000 cross-kind identity trigger. Exact replay
does not re-run current configuration or elapsed-time checks. Initial
ingestion checks canonical current revision, immutable order content,
historical actor association, immutable payment history, actual before/after
lifecycle and original requested tender. First online collection checks
exact current configuration. Cancellation validates historical published
reason against exact config version; Undo validates immutable event time
against the original Done time, not delayed sync arrival.

Gateway/core owner must add an isolated typed route, suggested
MATERIALIZE_LOCAL_ORDER_TRANSITION, with exact
`{dayId,epoch,commandId,kind,intent,configurationVersion,expectedRevision,envelope,payloadDigest,plan}`.
Derive plan and digest on trusted server from parsed envelope. The active
prepared-day 122000 private xid context must include this action, and only
the exact private adapter may materialize its event. Existing local POS
Done routes stay unchanged. Local pending typed work must retain Ready's
null config version and route by event source/fulfillment, not a broad
generic materializer. The new method is not suitable for arbitrary IPC or
HTTP input without the existing authenticated primary ingress.

## Verification

Native SQLite tests exercise genuine services, receipt transaction and
recipe stock: primary online Ready and collection with immutable split,
wrong attendance/revision/config, exact concurrent replay; paid POS
cancellation releases stock; paid Done → timed Undo → paid redo compensated
stock without duplicate payment; expired Undo denied; prepared online pickup
cancellation consumes stock without tender. Existing primary Done and POS
fixtures rerun.

Native PostgreSQL 17.12 exact full migration chain (351 including this
stage): the new actual materializer fixture covers local Ready tracking,
exact first collection/replay/partial rollback and tampered tender; paid
POS cancellation reason/receipt, expired and valid Undo, existing paid
redo, exact journal and preserved tender. The existing extensive
multi-device Done/native prepared-opening regression also passes in UTF8.

Run:

- `npm test -- packages/application/src/managedLocalOrders.sqlite.test.ts`
  or targeted Vitest CLI.
- `scripts/operations-multidevice-local-order-transition-postgres.sql`
  on a fresh isolated database with all migrations, UTF8, never production.

Combined route and activated prepared-day integration remain separate
from these isolated typed-domain and PostgreSQL materializer tests.
