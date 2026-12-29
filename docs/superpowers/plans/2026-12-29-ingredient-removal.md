# Ingredient Removal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Allow a customer to remove selected base ingredients, with exact inventory and immutable order evidence.

**Architecture:** Add optional `removableIngredients` product definitions to canonical publication and explicit `removedIngredients` order line snapshots. Validate at admin publication, public intake and acceptance; stock only excludes mapped base recipes. Retain historical snapshots and default-off capability.

**Tech Stack:** React/TypeScript, PostgreSQL, native SQLite, Deno Edge, Chromium.

**Spec:** `docs/superpowers/specs/2026-12-29-ingredient-removal-design.md`

## Global Constraints

No production migration, release, feature enablement or live catalog writes. No secret use, no fake ingredients, no price change, no note parsing, no hidden inventory data in public projection. Preserve legacy empty fields/replay and independent online vs POS order IDs.

## Review Focus

- Duplicate IDs/labels/mappings, cross-product mapping and crafted payload: reject.
- Product recipe changes after cart or intake: fail closed rather than silently omit or consume wrong stock.
- Same product with different removals: separate cart lines.
- Ingredient also present in extra or beverage: only base recipe subtraction.
- Empty/no-recipe products: explicitly configured kitchen-only labels; historical orders use original immutable label.

## Tasks

- [x] Add failing parser/domain tests for validated removal definitions, legacy omission and order snapshot binding; implement `parseIngredientRemovals`, `resolveIngredientRemovals`, `assertIngredientRemovalRecipeMapping`.
- [x] Add SQL fixture for owner publication and forged removal placement; implement migration with product JSON property, canonical builder/materializer/validation, safe public projection and server placement exact authority.
- [x] Add Deno intake tests and implement bounded canonical selection, public projection, disabled defaults.
- [x] Add native SQLite acceptance/stock tests and implement order snapshot, draft/sync parsing and base-only recipe calculation.
- [ ] Add Menu and Admin Chromium tests, implement product editor options and customer line-specific customization, cart and Operations/receipt display.
- [ ] Run native PostgreSQL, SQLite, Deno, targeted browser + full repository tests, stage exact isolated source and report blockers.

## Local verification and activation gate

- PostgreSQL 17.12: chronological 315-migration chain and repository SQL smoke passed; new native fixture exercises owner publication, forged payload and old-terminal omission rejection, immutable inventory and historical profit/cost coverage.
- Native SQLite: 16 acceptance/receipt cases passed (including exact base-only stock use, extra consumption, collection/undo, immutable receipt labels).
- Chromium: 9 combined Menu tests across 390/1440 plus 320px note, retry, stale choice rejection; 3 Operations tests with real local acceptance, card display, split payment and rejection; Admin exact mapping editor scenario passed.
- Whole repository local unit tests: 2825/2825. Architecture guards passed. Hosted CI and signed terminal acceptance remain separate gates.
- Current deployed catalog has no base recipe rows on active products. To configure a kitchen-only removal, the authorized owner must explicitly add a label. A product with base recipes requires an exact existing ingredient mapping. Never create an inventory item or quantity automatically.
- Keep `TUX_ONLINE_INGREDIENT_REMOVALS_ENABLED` unset/off in both catalog-public and order-intake until the additive migration and backend are applied, updated terminal compatibility and end-to-end rollout are verified, and explicit release approval is obtained. No legacy terminal should be asked to consume a new removal-bearing request. The SQL placement fence fails closed if an old terminal drops the selection.
