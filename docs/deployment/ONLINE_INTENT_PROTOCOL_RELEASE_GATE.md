# Online payment-intent protocol: compatibility and release gate

The new Menu sends an exact reviewed total and payment allocation (Cash,
InstaPay, or their split). New Operations accepts the immutable request and
recognizes tender only at collection or confirmed delivery. Neither value can
be invented for a legacy request. Historic requests and exact idempotent
retries remain supported.

## Compatibility boundaries

- Fresh pre-intent Menu clients omit both quote and allocation. The strict Edge
  endpoint returns a definite `invalid_request` (HTTP 409) with a reload
  message, rather than a code unknown to old cached JavaScript. No order is
  created; never infer a total or split from current prices. The original
  cached page can preserve the cart but cannot render a newly introduced
  reload message; refresh the page to use the current checkout. Existing
  exact request/identity retries resolve before the strict fresh-request gate.
- The current Menu's explicit **Retry previous order** replays the original
  serialized payload and idempotency key (including old unquoted payloads);
  an ambiguous timeout does not silently rotate that key or infer acceptance.
- Old Operations v1/v2 list/claim/reject/release cannot represent modern intent.
  The 080000 migration filters their lists *before* pagination and locks the
  exact authorized shop/request before refusing a modern mutation. It does not
  erase a request or release an existing modern reservation. Modern v3/v2
  routes continue to use the original canonical reservation authority. The
  Edge adapter must call release v2 when the intent capability is present.
- This fence does not make an older Windows build compatible with modern
  active order snapshots. Never rely on a passing web test or automatic
  update manifest alone to prove that an installed legacy binary can recover
  modern orders or close a day.

## Required release sequence (controlled maintenance)

1. Record exact current deployed GitHub/Vercel/Edge/Windows versions, remote
   migrations and representative live function signatures, grants and
   trigger status using read-only checks. Remote history contains historical
   aliases and batches; **do not blindly replay main migrations or repair
   history**. Rehearse the exact pending migration sequence against the
   observed schema and synthetic legacy active, pending and closed-day data.
2. Before any protocol transition, pause public ordering using the existing
   authoritative controls. Wait for in-flight old order-intake requests to
   finish and confirm the authoritative request queue, accepted orders and
   Windows outbox are accounted for. A stale request arriving through old
   Edge while a new client gets a definite rejection could otherwise create
   an ambiguous duplicate. Do not clear, discard or force-resolve any unknown
   receipt or durable local event. If the Windows terminal is offline, defer.
3. Apply the reviewed migrations with consistent snapshot, permission and
   financial fences. Deploy the new `online-order-operations` Edge and
   Operations gateway with capability forwarding and modern release v2
   before a modern public request can be accepted. Deploy `operations-sync`,
   `worker-auth` and `operations-customer-contact` with their required schema.
4. Install/update the Windows Operations version on the real terminal; verify
   signed updater behavior, persistent local database, correct open-day/clock
   recovery and queued legacy event replay. Confirm the new version is able
   to receive, accept, cancel, reject, settle and reconcile a modern synthetic
   request using an isolated environment. The new web Operations build must
   pass equivalent browser and mobile tests; old devices remain fenced.
5. Deploy the new Menu and strict `order-intake` Edge together during the
   pause. Confirm old cached fresh checkout gets the definite error without an
   insert; exact old accepted request can still replay without a new order.
   Verify modern cash, InstaPay and split pickup, ready/collected status,
   totals, receipt and idempotency throughout all three products. Keep public
   delivery disabled and Google/Brevo/email-provider activation deferred
   until their separate acceptance and account/zone release gates are met.
6. Resume public pickup only after the actual updated terminal and current
   Menu build are confirmed compatible. Record release SHA, migration state,
   actual canary results and receipts. On failure pause new intake first;
   preserve all pending, accepted and closed-day records. Do not roll back to
   an old binary/schema while modern requests are active or local events are
   pending. Prefer a reviewed forward repair.

No production deployment, test purchase, sender activation or remote data
change is authorized by this document.
