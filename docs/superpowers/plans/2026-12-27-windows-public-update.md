# Windows public update activation Implementation Plan

**Goal:** Deliver a single, permanently feed-enabled Windows installer with a secure public signed GitHub distribution channel.

**Architecture:** Keep the existing updater and public deployment configuration. Store only the public key in the source; isolate the encrypted private key in an approval-gated GitHub environment restricted to main. Build and verify the actual Windows installer without signing secrets; a separately gated publishing job signs the exact tested bytes, publishes an immutable release, then publishes the signed manifest last. Verify a real GitHub HTTPS/CDN upgrade on a hosted Windows runner with synthetic local SQLite only.

**Spec:** `docs/deployment/windows-signed-release-plan.md`, with owner-approved protected GitHub Secret custody and public publication (2026-12-27). No business data, credentials, or private key in release assets, commits or logs. No new paid service. No live cashier, database or printer writes.

- [ ] Add release workflow, static security gate tests, and exact artifact/manifest verification; resolve official Actions tags to immutable commits.
- [ ] Set up protected `windows-release` environment, authorized owner reviewer, main-only deployment, immutable Releases, dedicated manifest-only branch; store private Ed25519 key as encrypted environment secret, commit only public PEM and version 0.1.9.
- [ ] Typecheck/lint/tests and native installer build; create reviewed commit on main via PR (no runtime production config change other than desktop packaging).
- [ ] Run release workflow build, verify artifact SHA/actual installed PIN; owner review gate before publication; sign manifest and publish immutable versioned installer, then public manifest; verify publicly downloaded exact bytes and signature.
- [ ] Actual GitHub-hosted end-to-end update from a CI-only previous-version bootstrap (not published) on clean ephemeral hosted Windows VM, verify installed version, restart, synthetic DB and backup; no second physical device. Deliver final installer link only after this gate passes.
- [ ] Preserve key custody and publish/refresh runbook; avoid claim of Authenticode or physical printer/power-loss testing.
