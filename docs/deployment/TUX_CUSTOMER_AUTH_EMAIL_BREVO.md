# TUX Burger customer account email: Brevo + Supabase Auth

**QA/staging preparation only.** No external messages, sender, SMTP credentials,
DNS, dashboard changes, account provider activation, billing, or deployments are
authorized by this document. Keep public account and delivery feature flags gated
off until the independent release checks below are completed.

## What we send

Only authentication transaction emails requested by the customer:

- Subject: **Confirm your TUX account** — Confirm signup.
- Subject: **Reset your TUX password** — Reset password.

The HTML source in `supabase/templates/customer-auth/` uses text branding,
one high-contrast action, responsive layout, no fonts/images fetched from the
web, analytics pixels, marketing content, customer PII, or invented token.
Supabase Auth renders its actual template variables; Brevo provides the SMTP
transport. No marketing contact list, campaign, automation, webhook, Brevo API
key or payment method is required.

## Choose the template version deliberately

**Current compatibility**: the `*-current-pkce.html` pair uses
`{{ .ConfirmationURL }}`, the provider-generated link. Existing Menu SDK
uses PKCE with `detectSessionInUrl: true`, and signup and reset supply
`/account/confirm` and `/account/reset` respectively. The generated link
includes the original allowed redirect and works in the browser that requested
the action. The code verifier is browser-local. This pair is not ideal for the
common customer who opens the email on another device.

**Preferred cross-device**: the `*-cross-device.html` pair uses the real
`{{ .SiteURL }}` and `{{ .TokenHash }}` variables with a fixed first-party
route `/account/email-action#type=signup&token_hash=...` for confirmation and
`type=recovery` for reset. The URL fragment is not sent in a GET or ordinary
HTTP referrer. Load the app, capture and remove the fragment immediately,
present an explicit Confirm email/Continue button, and only on that intentional
action POST `verifyOtp({token_hash, type})` to the project's Supabase Auth.
No automatic verification on mount, GET or link preview. The token must remain
in ephemeral memory only, never persisted, forwarded, logged, screenshot, or
sent to analytics. Reject any other type, extra/duplicate parameter or arbitrary
redirect. The isolated callback must never replace a main account session. The exact signup type is intentional: GoTrue generic email verification accepts both confirmation and recovery tokens.
A recovery session must be ephemeral and pinned to the correct user and exact
bearer. After confirming/resetting, require normal login; never expose stale
history from another subject. Install the cross-device pair only after this
exact callback is deployed and passes full GoTrue/Mailpit acceptance.

Supabase documents the token-hash verification pattern and the browser-local
PKCE constraint. See [Email templates](https://supabase.com/docs/guides/auth/auth-email-templates),
[PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow), and
[verifyOtp](https://supabase.com/docs/reference/javascript/auth-verifyotp).

## Brevo free account / sending identity

1. Register a **Free** account. Do not select paid plans, credits, a dedicated
   IP or marketing services. Complete Brevo's legitimate account/transactional
   verification when prompted.
2. In [Brevo SMTP & API](https://app.brevo.com/settings/keys/smtp), create a
   dedicated SMTP key named `TUX Supabase Auth`. Record the SMTP login shown
   by Brevo (it may be generated as an address at smtp-brevo.com, not the
   account login). Treat the SMTP key like a password; enter it directly in
   the trusted Supabase dashboard, never in chat, frontend, repository,
   screenshots, or Vercel public variables. The API key is not the SMTP key.
3. Set up a real business-owned sender address, e.g.
   `no-reply@<owned-business-domain>`, and sender name **TUX Burger**.
   Do not claim that example domain or address already exists. Verify the
   sender if Brevo requests a code. Do not use the project URL
   `tux-menu.vercel.app` as a mail domain; we do not control vercel.app DNS.
4. Production deliverability: authenticate the sender's actual domain in
   Brevo > Settings > Senders, Domains, IPs > Domains. Add the precise Brevo
   ownership, DKIM and DMARC DNS records in the real domain's DNS host;
   preserve existing mail records and do not create duplicate DMARC records.
   Free Gmail/Yahoo-style domains cannot be domain-authenticated. A sender
   verified by email alone can be useful for tightly scoped testing but is
   not evidence of production deliverability. Domain purchase/paid mail
   services are not implicitly approved.

Official references: [Brevo SMTP setup](https://help.brevo.com/hc/en-us/articles/7924908994450-Send-transactional-emails-using-Brevo-SMTP),
[SMTP key management](https://help.brevo.com/hc/en-us/articles/7959631848850-Create-and-manage-your-SMTP-keys),
[sender](https://help.brevo.com/hc/en-us/articles/208836149-Create-a-new-sender-From-name-and-From-email),
[domain authentication](https://help.brevo.com/hc/en-us/articles/12163873383186-Authenticate-your-domain-with-Brevo-Brevo-code-DKIM-DMARC).

## Supabase configuration (only after release authorization)

In the correct Supabase project's Authentication > Email > SMTP Settings
(the dashboard may label this Custom SMTP), enable custom SMTP and use:

| Field                    | Value                                           |
| ------------------------ | ----------------------------------------------- |
| Sender address           | The exact Brevo verified business sender        |
| Sender name              | TUX Burger                                      |
| SMTP host                | smtp-relay.brevo.com                            |
| Port                     | 587 (STARTTLS)                                  |
| SMTP username            | The exact SMTP login on Brevo's SMTP page       |
| SMTP password            | Dedicated Brevo SMTP key, directly in dashboard |
| Minimum sending interval | 60 seconds per user/action, initially           |

Use authenticated TLS. Do not configure an unrelated sender, disable TLS,
paste credentials in code, or expose them in VITE variables. Keep the Supabase
Send Email hook off unless separately reviewed (it overrides SMTP). Confirm
email must remain enabled under Authentication > Sign In / Providers > Email.
Never turn off confirmation to bypass delivery failures.

URL configuration: use the actual menu production origin
`https://tux-menu.vercel.app` as Site URL (no trailing slash). Allow only exact
`https://tux-menu.vercel.app/account/confirm` and
`https://tux-menu.vercel.app/account/reset` redirects for the original PKCE
flow; include other separately approved exact auth callback routes only.
For staging use its own exact origin/project, not an unrestricted wildcard.
Do not put the domain's email link on an unrelated preview deployment.

In Authentication > Emails, add the two appropriate HTML bodies and exact
subjects. The preferred templates require the new first-party callback;
never install them while only the prior PKCE route is deployed. Keep the
one-time expiration conservative (e.g. 3600 seconds, subject to security review)
and confirm the same setting affects other auth links. Configure a conservative
initial project-wide email rate (for example 10/hour), retain abuse throttles
and consider the daily external provider quota; 10/hour allows at most 240
email requests per continuous day, not an independent provider hard cap.
Before public signup, test abuse protection without breaking reset recovery.

[Supabase custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp),
[URL configuration](https://supabase.com/docs/guides/auth/redirect-urls),
[Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits),
[production security](https://supabase.com/docs/guides/security/production-checklist).

## Free quota and tracking gate

Checked official Brevo documentation on 2026-12-28: Free includes 300 messages
per day, shared by marketing and transactional sending, unused quota does not
roll over. Up to 1,000 extra transactional messages may be queued when the daily
limit is reached, which could expire an auth link before it is delivered.
Treat signup and reset as scarce security traffic; monitor delivered/deferred
counts and never auto-upgrade. Supabase default email provider is for testing:
team-authorized recipients only and 2 emails/hour. Custom SMTP permits
configurable limits; verify actual settings in the dashboard. No guarantee that
the provider approves the account immediately or that every message is delivered.

Supabase warns that external click-tracking rewrites one-time auth links and can
cause failures. Brevo documents anonymization of opens/clicks, but that still
tracks aggregate clicks and is **not the same as disabling rewriting or pixels**.
Brevo's public documentation checked does not establish a guaranteed free-plan
SMTP-only switch to disable both. Do not invent a setting or assume anonymous
tracking solves it. Verify the actual Brevo transactional tracking options and
if necessary ask Brevo Support whether link rewriting and open-pixel injection
can be disabled for **all SMTP authentication messages**. Do not use a paid
feature without authorization. If no untracked path exists, keep public auth
gated off pending a reviewed alternative (e.g. OTP-code entry without links,
or a provider supporting untracked transactional delivery). The explicit
first-party confirmation step mitigates scanners consuming tokens; it does not
authorize external tracking of sensitive links.

References: [Brevo free plan](https://help.brevo.com/hc/en-us/articles/208580669-FAQs-What-are-the-limits-of-the-Free-plan),
[Brevo tracking anonymization](https://help.brevo.com/hc/en-us/articles/11643306229906-Can-I-anonymize-the-tracking-of-opens-and-clicks-for-my-emails),
[Supabase production checklist](https://supabase.com/docs/guides/deployment/going-into-prod),
[Brevo Support](https://help.brevo.com/hc/en-us/articles/360020434360-Contact-the-support-team).

## Activation gate / acceptance (no actual customer mail until approved)

1. Local GoTrue + local-only SMTP MIME capture (Mailpit or the included harness) with Confirm email enabled, actual template render,
   no provider network and only synthetic mailboxes.
2. Test signup on device A and link opened on clean browser B: no GET verification,
   one user-click POST, verified email and normal credential sign-in. Test reset
   across fresh device, new password accepted only for the intended verified
   recovery account, old password rejected; session never attached to unrelated
   logged-in account. Test malformed/duplicate type, conflicting subject, replay,
   expiry, invalid token hash, link scanner GET/prefetch, offline, timeout, double
   click, stale reply across sign-out/account switch, and back/forward history.
3. Inspect real mail headers and exact links only after permission for a
   designated private test recipient; no actual addresses in fixture tests,
   no secret URL in logs or screenshots. Confirm SPF/DKIM/DMARC and exact
   sender, no tracking, correct link in common email clients.
4. Keep email quota/warning and queue monitored. Approve rollout separately.
   Preserve existing Auth config snapshot and current template source; rollback
   disables new account signup / customer auth feature flag until issue fixed
   without deleting profiles, orders, or disabling verified email requirements.
5. Google login is a separate OAuth provider setup, never enabled by SMTP.

## Reproducible local verification

The official GoTrue v2.200.0 release and native PostgreSQL 17.12 were used
without Docker. Run `python scripts/qa/customer-auth-email-native.py <tools-dir>`
with the official [GoTrue release](https://github.com/supabase/auth/releases/tag/v2.200.0)
extracted as `<tools-dir>/gotrue/auth` plus its included migrations, and
`embedded-postgres@17.12.0-beta.19` installed under that tools directory
(a native non-root execution environment with Node and Python is required).
Ports 55334, 55335, 55337, and 55339 must be free. The harness creates a new
temporary database, binds all services to loopback, captures SMTP only in
memory, uses synthetic credentials and deletes its local database/logs on exit.
No Brevo connection, real address, secret key, or public deployment is involved.

Results: `docs/qa/customer-auth-email-native-qa.log` records the sanitized
actual GoTrue MIME and token acceptance/replay/purpose/expiry checks. Browser
fixture suite `e2e/menu-account/customer-email-action.e2e.ts` separately
proves user-click-only UI, normal sign-in, cross-device password recovery and
delayed cross-tab identity isolation. The template source was rendered with
Go's actual html/template engine, and all four variants were browser rendered
at 320, 390 and 1440px with no horizontal scrolling and one accessible CTA.
Live Brevo activation, authenticated sender, actual delivered untracked
message and public rollout remain unverified and require explicit approval.
