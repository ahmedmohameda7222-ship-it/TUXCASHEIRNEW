# TUX Native Android Admin Implementation Plan
> **For agentic workers:** REQUIRED: Use superpowers:executing-plans and test-driven-development. Mark only evidence-backed completed steps.

**Goal:** Fully native Android Admin (Jetpack Compose, no WebView), same authenticated server and canonical data as web Admin, safe signed updater.

**Architecture:** A tightly scoped client to the existing HTTPS BFF, encrypted session token storage in Android Keystore, CSRF protected mutations, typed route models and repository, native Material 3 adaptive screens. Server remains authority on roles, finance and stock. No offline enqueue of Admin mutations.

**Tech stack:** Kotlin 2.0, Compose Material 3, SDK 35, Gradle 8.9, Kotlin coroutines + JSON.

- [ ] Native build/toolchain and isolated checkout; prove native Compose build.
- [ ] TDD: fixed-origin HTTP transport, session parsing and encrypted cookies, permissions and safe request encoding, typed API contracts.
- [ ] Native shell, navigation, Light/Dark colors and safe-area keyboard, login/logout/profile, one shop.
- [ ] Home and Orders, including daily status, filtered history and details, read-only order operations.
- [ ] Catalog and Inventory with actual canonical items/product/image/recipe and unit workflows; Purchasing forms/history/contacts and credit owner-only.
- [ ] Customers, Staff and Delivery zones with edit flows and server enforcement of privileges.
- [ ] Finance account/method, expenses, daily close and profit distribution with exact minor units; Reports and actual PDF export.
- [ ] WhatsApp management/inbox, restaurant settings, error/empty/loading states and integration coverage.
- [ ] Native update manifest signature/hash/identity verification, package install confirmation, upgrade and state preservation; test-only signing first.
- [ ] Device/emulator matrix and contract parity with existing Admin, no missing business operations, offline and slow/failure checks, screenshots and APK verification. Do not publish without approval.
