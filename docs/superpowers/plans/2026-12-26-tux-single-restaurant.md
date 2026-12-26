# Single TUX restaurant implementation plan
> **For agentic workers:** use superpowers:executing-plans, TDD, and exact verification; sequential stage after WhatsApp local verification.
**Goal:** Implement only one visible restaurant, authenticated worker PIN only, no branch selector or workflow.
**Spec:** docs/superpowers/specs/2026-12-26-tux-single-restaurant.md
- [x] RED Admin zero/multiple/conflicting/archived shop tests; provider has one concrete authorized shop or unavailable, remove ShopSwitcher/All Shops control and obsolete CSS, retain draft navigation guard.
- [x] RED Operations first login (no branch list read/selection) and activated offline login tests; remove BrowserBootstrapGate branch UI/list/remembered selection; request PIN without user-supplied shop ID; server enforces exactly one active restaurant even for legacy explicit mismatched shop ID, no insecure bypass. Preserve worker authentication, canonical day reconcile, and remote-error semantics.
- [x] Reconcile employee creation/default shop, reports and related pages; reject or remove exposed branch-management endpoints and UI. Preserve historical tenant isolation, debt/history and migrations; avoid public branch directory or dead paths. Audit caller graph and actual menu projection.
- [x] Reconcile relevant auth tests to real single-shop session, no weakened domain/authorization assertions; test multiple active/archived/forged scope fails closed. Mobile desktop actual screenshots, fresh login, offline return, every active page.
- [ ] Build/test/typecheck/lint/local SQL/CI as appropriate, commit normal push no deploy. Only then resume paused Windows installer stage.

## Evidence and rollout
- Confirmed one active production restaurant via read-only inspection; four inactive historical shop records left untouched. Admin authentication filters business mapping by active lifecycle and rejects ambiguity. No production data was changed.
- RED/GREEN Admin scope, server business mapping, PIN-only bootstrap, verified generic device identity migration, and missing-cookie recovery. Missing cookie is distinct from explicit device rejection: only missing sessions may authenticate again through the trusted PIN bootstrap; lost network still uses the established offline rules. Bootstrap uses authoritative worker identity and fences conflicting cached PIN hashes.
- Local Admin browser matrix 23/23, Operations authenticated Chromium 3/3 including missing-cookie reauthentication and canonical order synchronization. Native Edge security verification must run on CI; mocked authorization checks reject wrong legacy identity, ambiguous active restaurants, signed request tampering and replay.
- No new DB migration for one-shop scope; the updated device-bootstrap Edge Function must be deployed alongside the Operations and Admin frontends at the approved release. Do not delete historical shop IDs; database reset is a separate later approved operation.
- WhatsApp previous CI format-only failures were traced to two source declaration files; both corrected with Prettier.
- Final frozen local regression: 521/521 suites, 2387/2387 tests; Admin/Operations/E2E TypeScript and targeted late application typechecks passed; both Vercel deployment contracts passed; lint and format passed (late touched files formatted and linted). Native Deno/PostgreSQL and full CI pending on synchronized draft commit.

Owner clarification: the restaurant name and address are configurable data, never a hard-coded business identity. The browser recovers only server-verified device identities or creates a new stable installation identity; no Maadi-specific key or ID. Existing receipt snapshots retain the configured historic address; old missing snapshots do not invent one. Desktop setup likewise resolves the sole restaurant from authenticated backend data, without embedding a shop ID.
Generalization verification: 15/15 focused unit, 10/10 Admin browser, 3/3 Operations browser, Admin/Operations/printing typechecks and changed-file lint passed. No Maadi name, UUID or address in runtime app/package/server/API source. Two historical catalog migrations retain explicitly scoped production data corrections and no-op on other deployments. Previous head native Edge, database, build and fast CI passed; no production writes.

Final generalized unit regression: Tests  2387 passed (2387).
