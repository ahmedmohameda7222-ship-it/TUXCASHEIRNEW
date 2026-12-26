# Single TUX WhatsApp Inbox Implementation Plan
> **For agentic workers:** execute independently scoped tasks, integrate and verify before release.
**Goal:** Replace overengineered WhatsApp management with one manual inbox using the existing official Cloud API integration.
**Architecture:** Preserve signed webhook, shared messages and worker auth. Consolidate Admin UI into one read-only/status workspace (no duplicate automation), Operations into manual inbox; align the backend state and pagination; keep actual connection setup separate from local fixture.
**Spec:** docs/superpowers/specs/2026-12-26-tux-whatsapp-manual-inbox-design.md
- [x] Operations UI: adaptive list/chat, compact composer, manual actions, no template/automation; tests and screenshots.
- [x] Admin UI: single status/inbox, remove deprecated routes/tabs, honest setup instructions, optional inline saved replies; tests/screenshots.
- [x] Backend: real status webhook, one-number auth/health, manual-only policy, canonical quick replies, bounded history where established, official coexistence schema handling; tests and migrations.
- [x] Integrate actual diffs, full typecheck/build/lint, isolated SQL/contract and browser verification, no paid requests or production messages; preserve old data.
- [ ] Commit and synchronize existing draft PR, verify exact HEAD and CI; deliver screenshots, remaining Meta setup requirements. No merge/deploy before owner approval.

Local integrated verification: 2392/2392 unit (522 suites); 39/39 Admin browser including old Home scope regressions; Operations 13 passed, 14 explicit historical viewport/theme conditional skips, no failures, new actual manual send/read/Back/attachment checks on desktop/tablet/mobile plus dark phone. Build, all typecheck, lint after lint-only fixes, WhatsApp security and architecture, migration version guard passed. Complete PGlite migration chain and actual WA/Home/reports SQL assertions passed; native PostgreSQL wired into existing CI run. Actual Meta registration, historical Coexistence import, physical device, and live message delivery intentionally remain unverified; user will test later. Operations unbounded initial history is a strict-audit performance item.
