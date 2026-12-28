# Menu customer accounts: release and local acceptance

Customer accounts are optional. Anonymous Menu ordering and capability-based guest
tracking continue even when customer Auth is unavailable. An authenticated order is
linked only at trusted intake time to the verified Supabase Auth subject; no guest
orders are imported or matched by contact number, email, or name.

## Feature gate (off by default)

- `VITE_MENU_CUSTOMER_AUTH_ENABLED=true` is an explicit build-time flag.
- `VITE_SUPABASE_URL`: Supabase project origin, HTTPS except disposable loopback testing.
- `VITE_SUPABASE_PUBLISHABLE_KEY`: publishable key or legacy **anon** JWT only.
  Never expose a secret or service-role key. Public signup must not imply any
  Admin/Operations memberships or device enrollment.
- Site URL and allowlisted redirect URLs must include the exact customer Menu origin
  and `/account/confirm` / `/account/reset`. PKCE verification and password
  recovery work in the browser that initiated the flow. If a link is opened
  elsewhere, restart in that browser or sign in after confirmation.
- Keep email confirmation required (auto-confirm OFF). Public signup must remain
  disabled/unreleased until verified email delivery, abuse settings, protected
  endpoint outsider tests, and permission review pass. The built-in hosted
  Supabase SMTP does not send arbitrary customer email reliably; configure and
  verify an approved custom SMTP sender or email hook separately. Never silently
  activate a paid provider or modify production Auth settings.
- Require current password on the Auth server (`auth.email.require_current_password = true` locally; hosted equivalent before activation). The provider must reject direct password updates without the current password except a valid recovery session. Never rely on the client form alone.
- Verify that the deployment keeps customer-menu Auth isolated from existing Admin
  and Operations device sessions. The browser only stores the customer SDK
  session under its own storage key. No credentials, account history or checkout
  token should be logged, placed in URLs, or written into public order payloads.

Official references:

- https://supabase.com/docs/guides/auth/auth-smtp
- https://supabase.com/docs/guides/auth/sessions/pkce-flow
- https://supabase.com/docs/guides/auth/passwords
- https://supabase.com/docs/guides/auth/testing-auth-flows
- https://supabase.com/docs/guides/database/postgres/row-level-security

## Local acceptance

Use a disposable local Supabase CLI project (no production connection), with full
migration chain and the existing Edge tests and account fixture. Confirm local
Mailpit capture; configure local email confirmation and exact loopback Menu
redirects before starting the local Auth instance. Use the actual current CLI
documentation for local setup, and `supabase status` for the local API and
Mailpit addresses. Do not copy production keys into the test.

For Supabase CLI v3, add the following only to a **disposable local copy** of
`supabase/config.toml` (do not run config push or link it to hosted Supabase):

```toml
[auth]
site_url = "http://127.0.0.1:5173"
additional_redirect_urls = ["http://127.0.0.1:5173/account/confirm", "http://127.0.0.1:5173/account/reset"]
enable_signup = true
[auth.email]
enable_signup = true
enable_confirmations = true
require_current_password = true
max_frequency = "1s"
[auth.rate_limit]
email_sent = 30
[local_smtp]
enabled = true
port = 54324
```

Run `supabase start` on a Docker-capable host, followed by `supabase db reset --local`
and `supabase status`. Mailpit intercepts the synthetic emails; no public SMTP
sender or network email provider is required. Keep any local configuration out
of deployment paths. See https://supabase.com/docs/guides/local-development/cli/config
and https://supabase.com/docs/guides/auth/testing-auth-flows.

1. Run isolated native PostgreSQL full migration fixtures including
   `scripts/menu-customer-accounts-postgres.sql`. This checks verified self-owned
   profiles, same-number isolation, immutable ownership, guest-only v1 receipt,
   owner-bound v2 receipt, safe keyset pagination and outsider reads.
2. Run the real Auth and Mailpit smoke script from the repository root with
   loopback-only environment variables:
   ```sh
   TEST_LOCAL_AUTH_MAILPIT=1 \
   TEST_SUPABASE_URL=http://127.0.0.1:54321 \
   TEST_MAILPIT_URL=http://127.0.0.1:54324 \
   TEST_MENU_ORIGIN=http://127.0.0.1:5173 \
   TEST_SUPABASE_PUBLISHABLE_KEY="$LOCAL_ANON_OR_PUBLISHABLE_KEY" \
   node scripts/test-local-customer-auth.mjs
   ```
   It performs real local sign-up, verifies email using captured Mailpit links and
   PKCE exchange, creates two profiles sharing a contact number, denies anonymous
   history and outsider RPCs, tests server rejection of absent/wrong current
   password, correct change, and valid recovery without current password, then
   checks that old passwords fail and new ones sign in. This creates only synthetic
   local identities; no order is submitted by this script.
3. Build and render the actual Menu with the feature disabled: guest ordering
   and tracking work; account route shows an unavailable state, no fake
   login/histories. Enable the flag in the disposable local stack only; test
   email/password registration, confirmation, profile editor, account checkout,
   order history, reset flow, logout, and a cross-tab identity change during an
   idempotent retry. Verify stale checkout retries never downgrade to guest or
   leak another customer's receipt. Test existing RLS and privileged Admin /
   Operations / Storage endpoints as a newly registered outsider using valid
   request shapes, and assert denial even with forged editable metadata.
4. Production activation requires user-approved email delivery configuration,
   authenticated outsider authorization evidence, expected URLs, and end-to-end
   verification on the actual deployed website. Do not treat successful
   native SQL or browser fixture tests as proof of real hosted email delivery.

No production data or Auth configuration is changed by this migration alone.

## Saved delivery addresses and profile security

Customer signup collects a name and a valid contact number; only after the email
is verified may the account create its profile. Existing customers can update
contact details or change their password by providing their current password.
The saved-address API is owner-scoped by authenticated subject, never telephone;
its write RPCs use revision checks and an explicit idempotent UUID. A retry of a
removed UUID cannot resurrect an address. A maximum of 20 addresses is allowed.
Existing order snapshots do not change when an address is edited or removed.

Address form: address, building number, optional apartment and landmark, plus
location detection or manual map selection. Coordinates are not displayed.
Optional Geoapify browser configuration: `VITE_MENU_GEOAPIFY_API_KEY` (see
[Geoapify setup](../../docs/deployment/GEOAPIFY_PROVIDER.md)); if configured it
takes precedence over the generic adapters. Otherwise optional configuration:
`VITE_MENU_REVERSE_GEOCODE_URL` (HTTPS reverse-geocoder
adapter accepting `lat` and `lon`, returning `features[0].properties.formatted`),
`VITE_TUX_MAP_TILE_URL` (HTTPS XYZ tile template), and `VITE_TUX_MAP_ATTRIBUTION`.
No external geocoder or tile traffic occurs before the user's location/map action.
No production provider or email activation is performed. Verify provider privacy,
quota, attribution, and actual local/released Auth integration before enabling.
Run `scripts/menu-customer-saved-addresses-postgres.sql` on an isolated database
with the complete migration chain; Playwright account fixtures cover GPS, manual
map selection, save/edit/remove, reset request and current-password verification.
