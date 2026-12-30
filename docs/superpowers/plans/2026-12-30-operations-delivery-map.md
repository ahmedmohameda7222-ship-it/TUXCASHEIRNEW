# Operations delivery map implementation plan

**Goal:** Safe address-to-zone POS delivery workflow with mapped and manual fallback.
**Architecture:** Additive canonical configuration and draft/fulfillment metadata; local calculation and SQL authority checks; owner configuration via Admin API and versioned zone mutation. A read-only interactive map uses existing Geoapify tiles/search conventions, with no external requests for customer name or telephone.
**Spec:** docs/superpowers/specs/2026-12-30-operations-delivery-map-design.md

- [x] Domain tests: inside/outside/boundary/overlap, stale zone, manual fallback, custom bounds and online exclusion; preserve optional data on parser round-trip.
- [x] SQL: additive publication and custom authorization, validate immutable captured zone and fee, preserve older client and settings compatibility. Native PostgreSQL migration/authority tests.
- [x] Admin: owner-only custom zone flag and maximum price, no polygon; preserve legacy native callers; rendering tests.
- [x] Operations: map search and pin, map legend and restaurant point, explicit manual fallback, custom fee bounded by policy; address edits invalidate confirmed location, `Place Order` validation and payment totals; rendered tests desktop/mobile. Geoapify absent or unavailable must never disable manual zone fallback.
- [x] Run targeted and full regression; no production writes.

Review focus: overlap ordering, edge points, search failure versus a known outside address, stale settings/fee, older cached versions, tampered fee/point and online quote. Existing offline event replay must remain valid.

Release preflight (not performed): Operations Vercel production does not yet have VITE_GEOAPIFY_API_KEY; set a browser-scoped public Geoapify key and verify the actual provider supports the Operations origin. For Windows, supply TUX_GEOAPIFY_PUBLIC_KEY as an approved public build variable and verify actual installed Electron file-origin provider compatibility before publishing a new signed version. Never expose a server-purpose credential. Apply the additive migration and deploy exact operations-sync (new snapshot parser) before the upgraded client. Leave current demo data and public Delivery gates unchanged.

Local validation: 2919/2919 unit tests, full typecheck and lint, two rendered POS map viewports plus one prior phone checkout regression (one scoped skip), PostgreSQL 17 applied all 322 migrations and nine SQL scenario scripts; existing Native PostgreSQL + actual Edge delivery browser suite 4/4. The POS map tests use deterministic provider fixtures, not a live key.
