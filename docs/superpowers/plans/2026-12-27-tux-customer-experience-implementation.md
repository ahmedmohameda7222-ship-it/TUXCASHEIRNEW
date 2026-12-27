# TUX Customer Experience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development or superpowers:executing-plans, with test-first changes and verification at the actual entrypoint. Steps use checkbox syntax.

**Goal:** Replace prototype-like states with a deliberate, cohesive, responsive TUX product without changing the commercial and operational contracts.

**Architecture:** Existing monorepo boundaries stay intact. Shared conventions are established in the three anchor surfaces, then reflected within the existing per-app shared UI components. Admin, Operations and Menu changes are isolated until integration, with independent installed-experience and cross-surface regression lanes. The existing Windows signing path remains an independent release, not part of this visual candidate.

**Tech stack:** Existing React/TypeScript/Vite, Playwright, Vitest, native SQLite/Electron, current authorization/API contracts; installed Admin implementation chosen after inspecting repository/package identity.

**Spec:** `docs/superpowers/specs/2026-12-27-tux-customer-experience-master.md` (verbatim approved user-supplied spec). Historical visual baseline is TUX-v0.1.8-Visual-QA-Evidence.zip; exact source baseline is main `2b27e84193be2dfda5d085ff5b4a8e84263bb2b3`, tree `bddc11207292922b9021517d621b7d58f3d942e6`.

## Global constraints

- No production writes, migration, merge, deploy, publish or release; test through isolated fixtures. Do not mix with separate approved Windows publication.
- Keep product languages and canonical terminology, role boundaries, authorization, money, tender, stock/recipe units, settlement and day states, immutable close, replay, receipts/printer and update trust intact. Real totals only; investigate display discrepancies without rewriting history.
- Preserve single terminal operations and independent apps; no new roles or extra device. Respect existing DESIGN.md and Admin UI engineering standard plus the approved Master spec.
- Real visual verification at normal display size and matched data; full-page images alone are insufficient. Verify all charged or signed state transitions without real customer messages or private data in evidence.
- No debug/test APK described as release; if real signing unavailable, disclose specific prerequisite and test only.

## Review focus

- Under load, a touch target is not buried by keyboard or task footer; latest input and selected state survive recoverable failure/back; validate with long orders/forms and short viewports.
- Missing/cancelled/unresolved data does not become zero or a falsely settled result. Verify cancelled purchases and unresolved finance, late adjustments, split orders, and exact persisted effects.
- Mixed Arabic/English titles, long numeric amounts, quantities/units and custom accents do not clip or invert numbers; use explicit statuses and contrast.
- Offline and reconnect cannot duplicate order or purchase and must distinguish local/pending/synced. Verify actual persisted outbox/idempotency and no unauthorized owner transitions.
- Installed clients cannot force reload/lose pending data during a transaction or claim real iPhone/device verification from simulation.

## Phase 1 — baseline and working anchor screens

- [x] Read complete master spec, source and previous archive; separate independent work lanes on exact main.
- [ ] Admin Purchasing at 360/390: reproduce current behavior, compare same data, scope and cancelled counts, compact metrics and rows, accessible filter sheet; review normal viewport and 3 visible complete short purchases at 390×844.
- [ ] Operations Review & Pay at 375: single contextual bar/task footer, tender and order choices with precise totals; long order/keyboard/double tap/zone changes; review matched screenshot.
- [ ] Menu Cart at 390: single task surface, preserve customizations, quantity and pricing, accessible initial/errors/confirmation; actual order-intake semantics and no real messages.
- [ ] Root reviews actual before/after screenshots, confirms approved patterns and critiques defects before accepting anchor gates.

## Phase 2 — implement surface requirements

- [ ] Admin 12 requirements: Home, Purchasing list/details/editor/return, Contacts/price history, Orders, Inventory and item workflows, Catalog, Finance/closed day, offline conflicts, WhatsApp, More/restaurant. Shared Admin shell and components; record route+state+tests and actual evidence.
- [ ] Operations §4: worker identity/nav, POS, extras/layout editor, checkout, purchases/expenses, bulk stock/alerts, Board/delivery/returned, End Day, WhatsApp, worker color/PIN. No update/signing behavior changes. Verify desktop plus phone/tablet.
- [ ] Menu §5: Home, every category/deep-link, image fallback, Order Now and Cart, retry and pending checkout. Keep black/gold/photos and exact customer flow.
- [ ] Installed §6: Admin PWA boot/offline/deep links/keyboard/insets; Android infrastructure only after identity/signing check; build/test on integrated candidate with accurate label.
- [ ] Test-only independent cross-surface regression lane, baseline and integrated persisted effects, no business domain/migration changes.

## Phase 3 — integrated candidate review and delivery

- [ ] Apply reviewed lane commits or patches to local `ui/customer-product-polish` candidate; compare paths and resolve overlaps consciously. No merge to main, remote publish or deployment.
- [ ] Run full repo typecheck/lint/build/test, existing real browser suites and focused regressions. Use widths 320/360/375/390/430/768/1024/1280/1440, light/dark/small height/landscape, long mixed-language data and state matrix. Record exact revision, commands and exit/failures.
- [ ] Inspect all changed routes on actual phone-sized screenshot and desktop when supported, top/mid/bottom/keyboard where applicable; accessibility targets/contrast. Review any remaining prototype-like issues, iterate independent fixes; no hidden overflow as workaround.
- [ ] Verify approved task flow state persistence, financial, stock and order effects. Compare exact fixture data and no duplicates. Measure taps, scrolls and first useful content before/after under comparable conditions; document limitations rather than invent results.
- [ ] Build/test Admin APK from integrated source, verify signature/version/hash/install/launch and label device/emulator/browser simulations. Preserve existing PWA/session/permissions and pending data across update. Document actual blockers.
- [ ] Save durable source patch/commit, matched screenshot archive, reports/route ledger, optional interaction recordings, build/install evidence and rollback instructions. Report in Egyptian Arabic distinguishing implementation complete, QA verified, customer acceptance pending. Do not declare success unless actual evidence supports every mandatory case; no production release.
