# Web response security baseline — candidate only

Base: `35acd0478ada5487adb5bc0adaaac76f7b2f54bd`. No production configuration/deployment changed. Public HEAD requests to the Admin, Operations and Menu homepages returned 200 and HSTS, without CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy or Permissions-Policy response headers. The live `/account/google` response had public revalidation at observation; this candidate preserves the existing source's exact no-store/noindex/no-referrer callback rules. No authenticated production requests were made.

## Policy

- CSP `frame-ancestors 'none'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'`. X-Frame-Options DENY, MIME nosniff, Referrer-Policy no-referrer. No inline/eval allowance. Forms stay within app origin; external Google authorize and WhatsApp links remain standard navigation.
- Admin legacy routing must use the first continuing header rule (Vercel prohibits mixing legacy `routes` with modern `headers`); all filesystem/API/fallback rules preserved in their original order. Operations preserves seven rewrites and one cron. Menu preserves route-specific account callbacks and SPA fallback.
- Permissions: camera disabled everywhere, microphone only in Operations (WhatsApp voice), geolocation only in Operations and Menu. A permission policy is a ceiling, not automatic permission; the actual UI still requests user consent. Menu's explicit provider referrer controls, where configured, are not overridden in source. No blanket frame-src restriction: receipt previews use sandboxed srcDoc. No blanket media/connect/image/style restriction: the deployments contain configurable data, tile, reverse-geocoding and media origins. Operations' existing build-time constrained meta CSP remains unchanged. A future complete CSP needs an explicit production provider inventory and separately measured report-only and full runtime acceptance; this baseline is not a claim that every type of XSS/exfiltration is prevented.
- Vercel reference: https://vercel.com/docs/project-configuration/vercel-json; CSP directives: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy; Permissions Policy: https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Permissions_Policy.

## Verification

The new contract intentionally failed on 4 existing missing headers/routing expectations pre-patch, then passed all 5 after patch (7 including the existing Menu policy). Admin deployment contract and exact Operations rewrite, packaging and Hobby function-budget tests passed. Actual local Chromium built app test `scripts/qa/web-response-security-browser.mjs` serves exact config headers over disposable loopback HTTP, blocks all external requests, renders all 3 bundles, confirms inline script denied, sandbox receipt frame loads, browser permission ceilings, and all 3 third-party iframe navigations denied. Exact Menu callback headers are verified. No hosted Vercel route engine was emulated/claimed; post-approved-deploy HEAD and actual production flows are still required.

Existing browser regression suites were additionally run with exact candidate header values injected into local Vite preview and the Operations fake HTTP server (temporary fixture-only changes, not committed): Menu account/auth/address/tracking/receipt: 24 passed, 4 native delivery-fixture cases skipped; direct Geoapify map/geocoding mock: 1 passed. Admin auth/delivery/reports: 30 passed, 2 optional map-key cases skipped in first run; dedicated mock-key map/boundary tests then passed 5/5. Operations desktop POS and WhatsApp: 37 passed, 1 intentional skip. No live third-party OAuth provider, no real WhatsApp sends, no physical camera/mic access and no production customer data were used. Explicit browser permissions and mocked flows are not actual provider or physical device acceptance.

Reproduce the standalone enforcement check after building the web apps:

```sh
npm run build:domain
npm run build -w @tux/admin
npm run build -w @tux/operations
npm run build:menu
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/path/to/chromium node scripts/qa/web-response-security-browser.mjs
```
