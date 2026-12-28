# Staged multi-device protocol QA — 2026-12-28

The implementation remains disabled. No public RPC, app grant, client activation, deployed migration, or Business Day closure was performed.

## Test-first original local work

- Diagnostic patch: 4 expected failures RED, then 22/22 targeted tests GREEN; 2,736/2,736 exact source unit suite (559 suites) and application typecheck GREEN. That independent patch was delivered separately.
- New protocol SQL acceptance RED on actual PGlite 17.5 after all 300 baseline migrations replayed: `relation "private.operations_multidevice_presence" does not exist`.
- First implementation fixture exposed real existing immutable placement subtotal trigger; fixed fixture to materialize actual order/item/payment and required expected command event kind + authenticated worker actor, not an arbitrary matching command ID.
- PGlite 17.5: 301/301 migrations replayed, protocol acceptance passed.
- Native PostgreSQL 17.12 x86_64: 301/301 migrations replayed, actual receipt acceptance passed, independently connected races observed the database advisory lock wait, and SHA256 genesis matched independent Node calculation.

Observed native command output before cloud reset (excerpt):
```
PostgreSQL 17.12 on x86_64-pc-linux-gnu, compiled by gcc (Ubuntu 7.5.0-3ubuntu1~18.04) 7.5.0, 64-bit
Applied 301 migration files in isolated PostgreSQL
PASS private writer uniqueness, scoped presence, exact queue/receipt idempotency, admission fence and exact journal proof; no actual close
PASS native complete protocol acceptance
ERROR: TUX_MULTIDEVICE_WRITER_ALREADY_CLAIMED [expected competing writer]
PASS concurrent writer activation: second transaction waited on real advisory lock and failed after first commit
PASS coincident duplicate command id: one durable admission, exact retry result
ERROR: TUX_MULTIDEVICE_ADMISSION_FENCED [expected late admission]
PASS concurrent seal/admission: late command blocked; earlier command still claimable for draining
PASS cross-language SHA-256 genesis
```

The test DB was isolated at loopback, disposable, with provider test stubs. Real business data was not queried or modified.

## Persistence interruption and exact-source gate

Execution environment reset before the original stage files and full native log could be hashed/uploaded. The SQL migration and acceptance test here were recovered from recorded source and dependent edits; the architecture specification was reconstructed. Therefore, these exact persisted blobs still require fresh unit, native PostgreSQL migration/concurrency and integration verification. Do not equate the prior original local test pass with proof of bit-for-bit identity of restored blobs.

- Recovered migration Git blob: 081b66726bbaf8d5c72cc91dc3ba4ad5f7347c7c
- Recovered fixture Git blob: 176b940250a5ffd992c8440b0853de21eafa5219
- Reconstructed specification Git blob: f0f9128715f093711d6cbae5638fe889c600c2e3
- Updated native migration harness: 3db4a3f8dbb212c7240163f444242b711bf33257
- Baseline: 89ab69f47d1674c7d97bdcacab1af6b0f4cbdd44

The migration includes private owner-only staged writer/queue/journal functions. The recorded JOURNAL_VERIFIED state is not financial close or handoff authority. Client-side durable protocol, actual worker auth/attendance, mobile projections/online command gateway, seal readiness/draft proof, direct purchase/online-order/financial fences, server-confirmed reconciliation, legacy client isolation, and two-device end-to-end testing remain release gates. Do not merge this stage into a production release.

## Exact persisted commit retest, 11:49 CET

Downloaded commit 936fe638545d75809b1c7d24b1104722a99debaa from GitHub after reconnection; migration, test and harness Git blob hashes matched the recovered manifest above. Re-ran actual PostgreSQL 17.12 x86_64 in a new disposable isolated database at loopback. Result: 301/301 migrations, protocol SQL fixture passed, three independently connected races passed with real advisory-lock blocking observed. Independent Node SHA256 implementation matched server genesis and nonempty 2-receipt journal digest; server registered sequence 2 then 1, normalized to causal order, and verified the exact seal proof.

- Scope: only migration/SQL protocol stage and races. No application or worker mobile flow enabled; no actual close.
- `native-exact.log` and `retest.mjs` were saved separately as Library QA artifacts.
- Native verified commit's economic/domain/runtime files are unchanged by this evidence-only documentation update.

Cross-language vector (all disposable fixture identities):
```json
{"shopId":"bc697c6b-b3c5-4d15-ba0f-7367d76d89a4","businessDayId":"f513d12f-df88-44d9-9b78-66faf30c3bea","epoch":2,"events":[{"sequence":1,"eventId":"ccd9039a-79cc-4057-a718-56372adc4d92","payloadDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},{"sequence":2,"eventId":"c5478612-fd2a-4dea-90ba-7d0b599c077b","payloadDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}],"genesis":"790ded7eb38caf307012e8189ccf772adbeabf7e9481c6eea27d71749f7f6e71","digest":"2d977402785ebc5403658167be7ef566e62eb8ad8ba02b4ef582122a590b73b7"}
```

## Composed stage on cutoff candidate
- Original backend + SQLite staged files composed onto a4f1dfd5980fe58d8d9e0f1e5b641c3a7c5ac1b4; original commits retained as parents (fb8d83430a9805e934d472347e2504f2df87dcfa).
- Presence/typed command migration (047000): real PostgreSQL 17.12 fixture red before implementation (function missing), green after full 303 migration replay, plus original protocol fixture. Same worker independent device presence mapped to one payroll session; replay, wrong proof/device, PIN rotation, scoped status and disconnect tested. Intentional private owner-only RPCs; no HTTP route or grants.
- Actual order service adapter (d30dbe9d6591e0d5cdd20702b69a81c8e704c6c0): first RED missing method, GREEN 24/24 real SQLite tests including existing lifecycle + existing journal suite; application and persistence type checks and changed-file ESLint pass. Full composed unit suite 2750/2750 (561 files). Times ~34s, local fixture only. Authenticated secondary Ready uses same coordinator and unchanged core business action, journal and actor atomically; duplicate request returns same receipts; stale revision and extra fields rejected. No current callers.
- Atomic server Ready migration (048000): RED missing function; GREEN native PG17.12 replay 304 migrations and all three existing multi-device acceptance fixtures. Exact canonical Ready materialization, journal registration and queue acknowledgment in one transaction, including duplicate replay and mismatched digest denial, unauthorized writer and actor denial, attempted financial rewrite rolled back; actual customer status READY_FOR_PICKUP changes and finance/payment/stock facts do not. Trusted future Edge must build plan and digest, not client. No production DB or deployed release touched.
- Remaining: real authenticated Edge/gateway, broker polling/typed transport, full mutation adapters (placement, settlement, cancel, return, direct purchases), primary event transport and atomic opening/attendance projection, exact canonical mobile read/drafts, close preparation and final reconciled seal, safe handoff, real two-device interruption tests/Windows update. This branch is explicitly **not live multi-device support**.
- Authenticated desktop Ready consumer (ce94d29049eda4d2c31eaa6e49ef2a5b06b47133): initial red reproduced actual lost-ACK failure (server no longer offers the already-ACKed command). GREEN durable SQLite resume-before-next-claim, exact receipt matching, no delivery marking on lost/mismatched ACK, predecessor/quarantine fences. Native SQLite + consumer targeted 13/13. HTTPS uses locally enrolled device session, rejects wrong shop/device, no bearer in request body, redirect disallowed. No startup or active route.
- Server handler and first-claim stage (049000): native PG17.12 replayed **305** migrations and all 4 protocol/presence/atomic/typed-claim fixtures; RED before typed function existed, GREEN verified current presence before first claim; revoked device work rejected before commit; already-claimed immutable work preserved after PIN rotation. Shared bounded HTTP handler uses verified-token dependency, no customer-supplied actor or materialization plan, validates deep Ready envelope, exact sorted JSON SHA256 includes writer metadata and only returns ACK after trusted atomic server adapter succeeds. Handler verified with non-production injected auth/DB callbacks; no Deno.serve or private RPC grants. Complete unit suite **2752/2752 (563 files)**; application, persistence, desktop and sync typecheck, changed-file ESLint pass.
- Do not expose this partial protocol: no full predecessor/event transport, activation, real Edge auth/DB adapter, all other command types, projection or closure gates. No laptop/mobile acceptance or actual Windows update has been performed for this new stage.

## Opt-in actual transport acceptance (Ready only)
- Secondary stage 050000: private PIN candidate lookup under enrolled device/day authority, existing 8-attempt rate-limit key/window (ninth denied, successful verified login clears), opaque proof hash and credential fingerprint, minimal canonical Ready projection. Native PostgreSQL 17.12 replay **306** migrations + **5** staged acceptance fixtures, all passed. Handler and browser gateway tests red first, then green.
- Actual local end-to-end fixture uses two independent Chromium contexts (desktop 1280x800 and phone 390x844), real loopback TLS HTTP, existing device-session manager, HMAC-signed **fixture-only** access tokens, trusted owner-only PostgreSQL callbacks and on-disk SQLite writer. Both devices sign in same worker → one accounting session; phone submits Ready and remains Preparing until canonical acknowledgment; actual board service journals transition, canonical materialization/receipt/ACK atomically commits; server destroys first ACK socket after commit → primary reads durable local pending journal **without** claiming another command; second exact ACK clears local pending. Both browsers read canonical Ready, phone command ACKNOWLEDGED, actual customer public tracking READY_FOR_PICKUP. Canonical transition count 1, journal count 2 (one seeded predecessor), immutable payment unchanged. Phone goes offline and preserves last read, shows no independent local write. This is a real HTTPS/DB/SQLite/browser execution, not a production UI test. The browser test initially caught native Window.fetch Illegal invocation; default fetch receiver now bound to globalThis; repeated successful runs after fix. A DOM timing assertion now waits explicitly for command status rather than conflating it with canonical order projection.
- Predecessor placement was deliberately seeded with exact local/canonical receipt identity, not V2 placement transport. The fixture never contacts actual Supabase Auth or hosted database; test access tokens are signed locally. No Deno.serve, active endpoint, public/service grants, shipped UI, Windows release or migration applied to production. Full command/activation/projection and safe closure gates remain.
- Reproduce in a disposable loopback PG17 DB only: run existing native PostgreSQL runner with `TEST_DATABASE_URL=postgres://...@127.0.0.1:.../...`, `TUX_NATIVE_READY_BROWSER_FIXTURE=1`, absolute `TUX_TEST_PG_MODULE` path to installed pg module, `TUX_TEST_CHROMIUM` absolute Chromium executable, optional `TUX_READY_BROWSER_EVIDENCE` existing output directory. Runner destroys/recreates test schemas; production is forbidden. Default unit suite skips the opt-in browser fixture.

## First secondary modern-pickup collection + timestamp reservation
- The **unapplied staged** atomic Ready, typed claim and secondary read migrations originally numbered 048000/049000/050000 were moved without content changes to 081000/082000/083000, respectively, to avoid collisions with separate customer integration. Foundation 043000 and presence 047000 unchanged. No live migration was renamed or applied; earlier branch commits retain evidence.
- New staged migration 084000: secondary Mark Done only for modern unpaid online pickup already Ready. Requires exact canonical order revision and published payment configuration version, private authenticated worker presence, verified command actor/day/device, immutable requested tender and exact configured Cash/InstaPay IDs and allocation. No payment override, legacy prepaid collection, POS, delivery or redo in this command. Existing local and V1 online collection behavior retained. Configuration check serializes under existing catalog publication advisory lock; current config must match before first claim and first materialization. Exact acknowledged replay remains available after later config changes.
- Native PostgreSQL 17.12 **307 migrations**, six staged fixtures. Local fixture RED before new admission function, then GREEN: canonical Cash EGP 400.01 and InstaPay EGP 539.99 (minor units 40001/53999), exact finance accounts, no premature recognition, stale revision/version rejected, changed tender rejected, incomplete materialization rollback, one collection receipt/2 immutable payment parts, exact ACK/replay and customer COLLECTED status. Native fixture uses real existing V1 predecessor placement/Ready ingest then staged registry; this is not yet a full V2 predecessor transport.
- Actual SQLite board transaction RED missing Done handler, GREEN 25/25 across Done, Ready, original inventory lifecycle and SQLite journal suites. New command calls same verified actor/coordinator and same existing markDone implementation, with original payment intent and no external payment fields. Exact repeated request returns stored receipt, stale revision/version and extra fields rejected, no second settlement; existing single-device markDone retains optional legitimate finalPayment.
- New collection SQL/transaction adapters remain dormant; Ready-only HTTP consumer intentionally does not claim unsupported Done. Need extend typed HTTP consumer/local pending transport + actual dual-context Done test, full placement/other actions, activation, real Supabase gateway, close preparation and final reconciled seal, actual devices/Windows update before release.
