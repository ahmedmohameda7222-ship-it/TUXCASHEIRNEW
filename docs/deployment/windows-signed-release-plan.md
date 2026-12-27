# Windows Operations release and update feed (proposal; inactive)

This is a release runbook, not approval to publish. The production package configuration, repository settings, Git refs, Releases, and secret storage remain unchanged. The native local HTTPS staged NSIS test verifies the installation mechanism, not the public CDN or a physical restaurant PC.

## Proposed no-cost distribution

The existing TUXCASHEIRNEW repository was verified public. No second hosting account, app API, separate database, or download token is required. Subject to owner approval, designate:

- Manifest: `https://raw.githubusercontent.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/windows-updates/stable.json` (dedicated branch, one small signed file only; protect branch writes).
- Installer: `https://github.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/releases/download/v<VERSION>/TUX-Operations-<VERSION>-x64.exe` (immutable release tag and exact filename). Do not use `latest/download`, a mutable filename, or a token.
- GitHub documents the release asset CDN as `release-assets.githubusercontent.com`. The client accepts one HTTPS 302 to this exact origin only for the pinned raw manifest pattern and its exact matching repository/version release asset. Manifest redirects and further asset redirects are rejected. The original signed URL, size and digest still decide which bytes can launch. The normal same-origin HTTPS feed remains supported without redirects.

GitHub Releases supports individual assets below 2 GiB and documents no total release bandwidth limit ([About releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases), [GitHub download domains](https://docs.github.com/en/actions/reference/runners/self-hosted-runners#accessible-domains-by-function), [release asset API](https://docs.github.com/en/rest/releases/assets#get-a-release-asset)). Enable immutable releases only with owner approval; GitHub then prevents replacing published assets or moving their tag ([Immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)). Current updater's own 512 MiB size cap is stricter.

Vercel Hobby is intended for personal, non-commercial use ([plan](https://vercel.com/docs/plans/hobby)); this commercial restaurant deployment should not rely on that plan for distribution. Supabase Free limits individual storage files to 50 MB ([limits](https://supabase.com/docs/guides/storage/uploads/file-limits)); our approximately 100 MB installer is too large. GitHub Pages also has a 1 GB site/soft bandwidth cap and commercial-use limits ([Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)). This proposal does **not** change current TUX hosting or plans.

## First trust setup — not done

1. Owner approves manifest URL, immutable GitHub distribution and public binary publication. No employee credentials, private tokens, live business data, or private signing key may be packaged or uploaded.
2. Owner designates the signing-key custodian. Generate one Ed25519 key pair on a trusted offline machine, storing the private PKCS#8 PEM under user-controlled restrictive permissions and encrypted backup. Keep it out of Git, CI, application builds, chats and logs. Export only the SPKI public PEM. Example local commands (use a private directory outside the repository):

   ```sh
   openssl genpkey -algorithm ED25519 -out /secure/tux-updates-private.pem
   openssl pkey -in /secure/tux-updates-private.pem -pubout -out /secure/tux-updates-public.pem
   ```

3. Use a fresh release version. A bootstrap build packages only these two public settings at build time (not at runtime): `TUX_UPDATE_MANIFEST_URL` as proposed above and `TUX_UPDATE_PUBLIC_KEY` as the approved SPKI public PEM contents. The existing public Supabase/Operations build settings remain unchanged. A build refuses a private PEM in the public-key setting. The installed package ignores environment overrides.
4. Check release version, source commit, package lock, native Windows launch, representative local DB, and exact installer SHA-256 from the approved CI evidence. Verify updater-enabled package with the same pinned public key. If current installed build has no feed, the owner must manually install this first feed-enabled version once; future installers must increment version even when only key/feed configuration changed.

## Every later release — explicit approval before publication

1. Finish native Windows CI and functional gates for a new immutable candidate; record source commit and approved installer SHA-256. Do not rebuild after signing. The CI artifact ZIP hash is **not** the EXE hash; compute the actual versioned EXE hash from the verified artifact.
2. On the owner's protected machine sign the exact file; default lifetime is seven days, optional final argument permits up to 30 days. Use the clean versioned release URL; never sign a temporary CDN URL. Example placeholders (not actual release or key):

   ```sh
   node scripts/sign-windows-update.mjs TUX-Operations-<VERSION>-x64.exe https://github.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/releases/download/v<VERSION>/TUX-Operations-<VERSION>-x64.exe <VERSION> /secure/tux-updates-private.pem stable.json 30
   node scripts/verify-windows-update.mjs TUX-Operations-<VERSION>-x64.exe stable.json https://raw.githubusercontent.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/windows-updates/stable.json /secure/tux-updates-public.pem <VERSION> <APPROVED-EXE-SHA256>
   ```

   The verifier checks the reviewed hash, signed manifest, public-key fingerprint, version, file name, URL and size. It is local-only; it does not publish or establish that a key is approved (the owner must confirm the fingerprint independently). The existing installer size and signature validation still run on the cashier PC.

3. Create a draft GitHub Release targeting the approved source commit. Attach the exact tested EXE, verify draft asset size/digest against the approved hash, and verify tag target. Owner approves publish. Enable immutable release policy before publishing; publish the draft without changing its artifact. Check publicly accessible version-specific asset and CDN response, independently verify downloaded SHA-256. Publish the _signed_ `stable.json` to the controlled manifest branch only after artifact verification. Never move a tag, overwrite a version, or advertise an unverified asset. A failed gate leaves manifest unchanged.
4. Use only a staged test machine before store rollout. Test real update from feed-enabled previous version with synthetic and backed-up local database; test offline, corrupted content and retry behavior; preserve customer/business data. The local staged GitHub transport tests use synthetic responses and the existing native test uses loopback HTTPS; actual GitHub-hosted end-to-end is pending approval and must be run separately.

The manifest expires; refresh it before expiration with the _same_ reviewed EXE and signing key, never extending beyond 30 days per signature. This is intentionally a manual, owner-controlled task (e.g. refresh every 25 days for a 30-day signature). An expired, unreachable, invalid or unavailable manifest defers update and leaves the existing app available. Stale lower-version manifests cannot downgrade a device. Machines offline or busy for a long time can update at a later startup after manifest refresh. A release must have a higher version than installed. A failed installation attempt is suppressed for that target, and a manual reinstall or higher version remains possible. Key rotation/loss requires a new trusted bootstrap installer; the remote manifest cannot change the embedded trust key. Do not automate key storage or secret creation without separate authorization.

Ed25519 authenticates the update content and its manifest, not Windows Authenticode. The current unsigned installer can still trigger Windows SmartScreen; do not disable Windows protections. Native NSIS update, backup and restart were tested in synthetic Windows CI, not hardware/power-loss recovery or arbitrary future migrations. Remediation for a broken installed binary is a separately reviewed higher-version installer or supervised restoration of the verified SQLite backup, never deleting the database. Printer and physical terminal acceptance remain required before relying on automatic store deployment.
