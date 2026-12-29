// Actual public GitHub update, on a fresh isolated hosted Windows runner only.
// The actual prior immutable public installer is verified before installation.
import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { extractFile, uncache } from '@electron/asar';
import { _electron as electron } from '@playwright/test';
import { validateUpdateManifest } from '../apps/operations-desktop/src/main/startupUpdater.ts';
import { canUpdateBeforeStartup } from '../apps/operations-desktop/src/main/startupUpdateDatabase.ts';
import { downloadPriorInstaller, isNewerVersion } from './windows-public-update-baseline.mjs';

assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.ok(process.env.RUNNER_TEMP && process.env.APPDATA && process.env.USERPROFILE);
const root = await mkdtemp(join(process.env.RUNNER_TEMP, 'tux-public-update-'));
const dir = resolve('test-results/windows-public-update');
await mkdir(dir, { recursive: true });
const installed = join(root, 'installed');
const exe = join(installed, 'TUX Operations.exe');
const next = JSON.parse(await readFile('package.json', 'utf8')).version;
assert.equal(next, process.env.APPROVED_VERSION);
assert.match(process.env.APPROVED_SHA256 ?? '', /^[0-9a-f]{64}$/);
const prior = process.env.PRIOR_VERSION;
assert.ok(prior && isNewerVersion(next, prior));
const priorPin = {
  version: prior,
  sha256: process.env.PRIOR_SHA256,
  bytes: Number(process.env.PRIOR_BYTES),
};
const url =
  'https://raw.githubusercontent.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/windows-updates/stable.json';
const key = (await readFile('deployments/windows-update-public.pem', 'utf8')).trim();
const feed = { manifestUrl: url, publicKey: key };
const env = {
  ...process.env,
  TUX_UPDATE_MANIFEST_URL: url,
  TUX_UPDATE_PUBLIC_KEY: key,
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};
assert.notEqual(env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
assert.ok(existsSync(npmCli));
function run(command, args, runEnv = env) {
  const r = spawnSync(command, args, { env: runEnv, stdio: 'inherit', windowsHide: true });
  if (r.error) throw r.error;
  assert.equal(r.status, 0, `${command} failed (${r.status})`);
}
function ps(script) {
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...env, TUX_TEST_EXE: exe },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const count = () =>
  Number(
    ps(
      '@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TUX_TEST_EXE }).Count',
    ),
  );
function stop() {
  ps(
    'Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TUX_TEST_EXE } | Stop-Process -Force',
  );
}
async function until(fn, message, ms = 180000) {
  const end = Date.now() + ms;
  let last;
  do {
    try {
      if (await fn()) return;
    } catch (e) {
      last = e;
    }
    await delay(400);
  } while (Date.now() < end);
  throw Error(message, { cause: last });
}
// Startup may open a transient Checking for updates or System updated window
// before the actual Operations PIN window. Never bind a PIN assertion to the
// first BrowserWindow: re-identify the live renderer by its real PIN control.
async function pinWindow(application, { observeChecking = false } = {}) {
  let pin;
  let checkingObserved = false;
  await until(
    async () => {
      for (const candidate of application.windows()) {
        if (candidate.isClosed()) continue;
        try {
          if (
            observeChecking &&
            !checkingObserved &&
            (await candidate.getByRole('heading', { name: 'Checking for updates' }).isVisible())
          ) {
            await candidate.screenshot({ path: join(dir, '02-public-current-checking.png') });
            checkingObserved = true;
          }
          if (await candidate.getByLabel(/Enter PIN to (Sign In|Start Day)/).isVisible()) {
            pin = candidate;
            return true;
          }
        } catch (error) {
          // A transient window may be destroyed between isClosed and a locator
          // operation. A live window with an unexpected error still fails.
          if (!candidate.isClosed() && !/closed|Target page/i.test(String(error))) throw error;
        }
      }
      return false;
    },
    'Actual Operations PIN window not reachable after startup',
    60000,
  );
  assert.ok(pin && !pin.isClosed());
  return { pin, checkingObserved };
}
function metadata() {
  const asar = join(installed, 'resources', 'app.asar');
  uncache(asar);
  return JSON.parse(extractFile(asar, 'package.json').toString('utf8'));
}
function facts(file, includeDraftStores = false) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    return Object.fromEntries(
      [
        'shops',
        'workers',
        'configuration_snapshots',
        'inventory_items',
        'business_days',
        'orders',
        'worker_sessions',
        'outbox_events',
        ...(includeDraftStores ? ['order_drafts', 'parked_order_drafts'] : []),
      ].map((t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY ROWID`).all()]),
    );
  } finally {
    db.close();
  }
}
function draftTables(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('order_drafts','parked_order_drafts') ORDER BY name",
      )
      .all()
      .map((row) => row.name);
  } finally {
    db.close();
  }
}
async function fileSha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
let app;
try {
  // Wait for the public raw CDN to expose the *exact* signature, version and approved artifact hash.
  await until(async () => {
    const response = await fetch(url, {
      headers: { 'Cache-Control': 'no-cache' },
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return false;
    const m = validateUpdateManifest(
      await response.json(),
      feed,
      prior,
      Math.floor(Date.now() / 1000),
    );
    return m?.version === next && m.sha256 === process.env.APPROVED_SHA256;
  }, 'Public stable manifest did not match approved release');
  // Actual immutable version captured from the verified stable feed before publishing.
  const bootstrap = join(root, `TUX-Operations-${prior}-x64.exe`);
  await downloadPriorInstaller(priorPin, bootstrap);
  assert.equal(await fileSha256(bootstrap), priorPin.sha256);
  run(bootstrap, ['/S', `/D=${installed}`]);
  assert.ok(existsSync(exe));
  const old = metadata();
  assert.equal(old.version, prior);
  assert.equal(old.name, 'tux-v2');
  // This is a fresh hosted CI VM, not a customer's machine. Refuse any existing profile.
  const profile = join(process.env.APPDATA, old.productName || old.name);
  const appData = await realpath(process.env.APPDATA),
    user = await realpath(process.env.USERPROFILE);
  assert.ok(appData.toLowerCase().startsWith(user.toLowerCase() + '\\'));
  assert.ok(!existsSync(profile), 'Refuse an existing profile');
  await mkdir(profile, { recursive: false });
  const db = join(profile, 'tux-operations-v2.sqlite3');
  run(process.execPath, [npmCli, 'run', 'dev:provision', '--', '--database', db], env);
  const provisioned = facts(db);
  assert.equal(provisioned.shops.length, 1);
  assert.equal(provisioned.workers.length, 2);
  assert.equal(provisioned.configuration_snapshots.length, 1);
  assert.ok(provisioned.inventory_items.length > 0);
  // dev:provision initializes the business database, not the separate draft store.
  // An unknown schema MUST defer the updater. Let the actual installed previous
  // version initialize its stores through the normal PIN startup, without any SQL
  // modifications, disabling the feed, or weakening the production safety gate.
  assert.deepEqual(draftTables(db), []);
  assert.equal(await canUpdateBeforeStartup(db), false);
  app = await electron.launch({ executablePath: exe, timeout: 60000, env });
  const { pin: initialPin } = await pinWindow(app);
  const initial = await app.evaluate(({ app }) => ({
    version: app.getVersion(),
    userData: app.getPath('userData'),
    packaged: app.isPackaged,
  }));
  assert.equal(initial.version, prior);
  assert.equal(initial.packaged, true);
  assert.equal(await realpath(initial.userData), await realpath(profile));
  await initialPin.screenshot({ path: join(dir, '00-prior-pin-schema-deferred.png') });
  await app.close();
  app = null;
  await until(() => count() === 0, 'Prior fixture process did not stop');
  assert.equal(metadata().version, prior);
  assert.equal(existsSync(join(profile, 'updates', `attempt-${next}`)), false);
  assert.equal(existsSync(join(profile, 'update-backups')), false);
  assert.deepEqual(facts(db), provisioned);
  assert.deepEqual(draftTables(db), ['order_drafts', 'parked_order_drafts']);
  const before = facts(db, true);
  assert.equal(before.order_drafts.length, 0);
  assert.equal(before.parked_order_drafts.length, 0);
  assert.equal(await canUpdateBeforeStartup(db), true);
  console.log(
    'Prior packaged PIN initialized the empty draft stores; original business facts preserved; startup update now eligible.',
  );
  app = await electron.launch({ executablePath: exe, timeout: 60000, env });
  const closed = app.waitForEvent('close', { timeout: 240000 });
  let progressObserved = false;
  try {
    const w = await app.firstWindow({ timeout: 30000 });
    await w
      .getByRole('heading', { name: 'Please wait, the system is updating' })
      .waitFor({ timeout: 30000 });
    await w.getByText('برجاء الانتظار، جارٍ تحديث النظام').waitFor({ timeout: 10000 });
    assert.equal(await w.getByLabel(/Enter PIN/).count(), 0);
    await w.screenshot({ path: join(dir, '01-public-update-progress.png') });
    progressObserved = true;
  } catch (e) {
    if (!/closed|Target page|timeout/i.test(String(e))) throw e;
    console.warn(
      'Public update progress window closed before screenshot; no progress observation claimed.',
    );
  }
  await closed;
  app = null;
  const attempt = join(profile, 'updates', `attempt-${next}`);
  await until(
    () => !existsSync(attempt) && count() > 0 && metadata().version === next,
    'Public update did not install and restart automatically',
  );
  assert.equal(
    ps('(Get-Item -LiteralPath $env:TUX_TEST_EXE).VersionInfo.ProductVersion'),
    `${next}.0`,
  );
  assert.deepEqual(facts(db, true), before);
  const backups = (await readdir(join(profile, 'update-backups'))).filter((x) =>
    x.endsWith('.backup'),
  );
  assert.equal(backups.length, 1);
  assert.deepEqual(facts(join(profile, 'update-backups', backups[0]), true), before);
  const downloaded = join(profile, 'updates', `TUX-Operations-${next}-x64.exe`);
  assert.equal(await fileSha256(downloaded), process.env.APPROVED_SHA256);
  stop();
  await until(() => count() === 0, 'Updated process did not stop');
  // The new binary is now running its normal current-version startup check.
  // Read only the bounded typed diagnostic written by the published binary.
  const diagnosticPath = join(profile, 'updates', 'startup-status.json');
  const previousCheck = JSON.parse(await readFile(diagnosticPath, 'utf8'));
  assert.equal(previousCheck.version, next);
  app = await electron.launch({ executablePath: exe, timeout: 60000, env });
  const { pin: w, checkingObserved } = await pinWindow(app, { observeChecking: true });
  const currentCheck = JSON.parse(await readFile(diagnosticPath, 'utf8'));
  assert.equal(currentCheck.version, next);
  assert.equal(currentCheck.status, 'CURRENT', 'Current-version startup must verify the live feed');
  assert.ok(
    Date.parse(currentCheck.checkedAt) > Date.parse(previousCheck.checkedAt),
    'Current-version relaunch must perform a fresh update check',
  );
  assert.equal(existsSync(attempt), false);
  assert.equal(await fileSha256(downloaded), process.env.APPROVED_SHA256);
  // A checking window must not remain open or hide the actual PIN renderer.
  for (const candidate of app.windows()) {
    if (!candidate.isClosed()) {
      assert.equal(
        await candidate.getByRole('heading', { name: 'Checking for updates' }).isVisible(),
        false,
      );
    }
  }
  console.log('Current-version live feed check completed; correct PIN window selected.');
  const actual = await app.evaluate(({ app }) => ({
    version: app.getVersion(),
    userData: app.getPath('userData'),
    packaged: app.isPackaged,
  }));
  assert.equal(actual.version, next);
  assert.equal(actual.packaged, true);
  assert.equal(await realpath(actual.userData), await realpath(profile));
  await w.screenshot({ path: join(dir, '02-public-updated-pin.png') });
  await app.close();
  app = null;
  assert.deepEqual(facts(db, true), before);
  const result = {
    priorVersion: prior,
    actualPriorImmutableInstaller: true,
    priorInstallerSha256: priorPin.sha256,
    priorInstallerBytes: priorPin.bytes,
    installedVersion: next,
    actualGitHubHttpsCdn: true,
    signedManifestVerified: true,
    initiallyDeferredForUnknownSchema: true,
    priorPackagedPinReachable: true,
    progressObserved,
    downloadedSha256: process.env.APPROVED_SHA256,
    automaticRestart: true,
    databasePreserved: true,
    backupPreserved: true,
    pinReachable: true,
    currentVersionFreshFeedCheck: true,
    currentVersionCheckingWindowObserved: checkingObserved,
    currentVersionCheckingWindowClosed: true,
    scope: 'Hosted Windows CI; synthetic local data; not a physical store or Authenticode test',
  };
  await writeFile(join(dir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(result);
} finally {
  await app?.close().catch(() => {});
  stop();
}
