# Public delivery staged release gate

## Current state (disabled)

This delivery stage implements saved-address quotes, account ownership, geographic fees,
immutable quote/version checks and the Operations lifecycle. It intentionally does not activate
public delivery.

- The production order-intake Edge entry point, `supabase/functions/order-intake/index.ts`, calls
  `handleOrderIntakeRequest` with `requireRequestedPaymentAllocation: true` only. It never sets
  `publicDeliveryEnabled`, so both new DELIVERY orders and delivery quotes fail closed.
- The existing `reject_new_public_delivery_v2` trigger independently rejects new DELIVERY
  inserts, including any attempted direct service-role insert.
- The new `zz_guard_saved_delivery_quote_v1` trigger additionally protects account ownership,
  saved address revision/coordinates, zone fee/geometry/version and publication version, and
  preserves immutable historical quotes. Its presence does not enable public ordering.
- Legacy delivery history remains readable and can complete its historical lifecycle; existing
  idempotent retries remain eligible for their original receipt.
- Manual fee zones have no geographic boundary and remain POS-only. No live map-provider key
  or customer delivery activation has been configured.

The PostgreSQL tests use disposable, isolated transactions and explicitly roll back historical
fixtures. Their temporarily disabled release gate is **not** a production activation process.

## Proposed future activation (requires separate approval)

1. Introduce a versioned, audited server-owned per-restaurant availability setting, default
   false, in a new reviewed migration. Replace the _function body_ of the existing
   `reject_new_public_delivery_v2` trigger with a fail-closed check of this protected setting.
   Retain the trigger itself, its privileges, and the saved quote guard. Do not manually disable
   a production trigger or grant clients direct updates to the setting.
2. Require the Edge entry point to read the trusted server-owned setting before allowing quotes
   or new delivery requests. Also require an explicit deployment environment flag with an exact
   enabled value, default disabled. Both gates must agree. Reject unauthenticated customers,
   invalid/unknown addresses, stale revisions and unverified fees as before; no client flag
   may enable this path.
3. Derive public Menu delivery availability from that same trusted setting and the existing
   opening hours/order type/payment eligibility rules. Keep guest pickup unaffected. Confirm
   real account signup/login, email verification, configured restricted map key, verified
   coordinates, and a real restaurant delivery polygon and fee before opening the gate.
4. Run integrated production-like staging checks on accepted/rejected/ready/dispatched/delivered/
   returned requests, all allowed tender arrangements, reconciliation, immutable original
   quotes, replay, owner/address isolation, configuration-version races and offline recovery.
   Include deliberate disabled-gate tests on both quote and submission endpoints.
5. After release approval, deploy the new migration and Edge code with both gates false,
   confirm pickup and tracking still work, configure restaurant zones, then explicitly enable
   trusted release gates and verify a controlled end-to-end order. On any failure, close the
   database availability setting first, then turn off Edge/Menu availability. Do not delete
   pending/accepted delivery records, alter their quote, or disable database triggers.

No step in this document is an instruction to activate public delivery in the present stage.
