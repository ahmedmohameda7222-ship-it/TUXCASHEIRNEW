// Isolated native Windows acceptance only. Never publish either fixture installer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, stat, writeFile, mkdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from '@playwright/test';
import { extractFile, uncache } from '@electron/asar';
import { signedUpdatePayload } from '../apps/operations-desktop/src/main/startupUpdater.ts';
import { canUpdateBeforeStartup } from '../apps/operations-desktop/src/main/startupUpdateDatabase.ts';

assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Only use on an isolated CI Windows runner');
assert.ok(process.env.RUNNER_TEMP);
const root = await mkdtemp(join(process.env.RUNNER_TEMP, 'tux-update-fixture-'));
const output = resolve('test-results/windows-staged-update');
await mkdir(output, { recursive: true });
const tlsKey = join(root, 'tls.key');
const ca = join(root, 'tls.pem');
const appName = 'TUX Operations Update Fixture';
const appId = 'com.tux.operations.updatefixture';
const oldVersion = '90.0.0';
const newVersion = '90.0.1';
const installed = join(root, 'installed');
// appId and executable productName do not set Electron's package-level userData
// path. Both fixture binaries must use the SAME isolated absolute profile even
// when NSIS automatically restarts the new binary without launch arguments.
const profile = join(root, 'user-data');
await mkdir(profile, { recursive: false });
const fixtureMain = 'apps/operations-desktop/dist/main/fixture-profile.cjs';
const fixtureSource = `const { app } = require('electron');\napp.setPath('userData', ${JSON.stringify(profile)});\napp.setPath('sessionData', ${JSON.stringify(profile)});\nrequire('./index.js');\n`;
function verifyFixtureAsar(asarPath, version) {
  // The installed archive is replaced at the same path during an NSIS upgrade.
  // @electron/asar caches header offsets by path; always inspect the fresh file.
  uncache(asarPath);
  const metadata = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'));
  assert.equal(metadata.name, 'tux-operations-update-fixture');
  assert.equal(metadata.main, fixtureMain);
  assert.equal(metadata.version, version);
  assert.equal(
    extractFile(asarPath, join(...fixtureMain.split('/'))).toString('utf8'),
    fixtureSource,
  );
}

const executable = join(installed, `${appName}.exe`);
const packagePath = resolve('package.json');
const originalPackage = await readFile(packagePath, 'utf8');
const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
assert.ok(existsSync(npmCli), 'Expected setup-node Windows npm CLI');
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} failed (${result.status})`);
}
function powershell(script, env = process.env) {
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...env, TUX_FIXTURE_EXE: executable },
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const gitOpenSSL = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
run(existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl', [
  'req',
  '-x509',
  '-newkey',
  'rsa:2048',
  '-nodes',
  '-days',
  '1',
  '-keyout',
  tlsKey,
  '-out',
  ca,
  '-subj',
  '/CN=127.0.0.1',
  '-addext',
  'subjectAltName=IP:127.0.0.1',
  '-addext',
  'basicConstraints=critical,CA:TRUE',
]);
const keys = generateKeyPairSync('ed25519');
let mode = 'missing';
let manifest;
let artifact;
const requests = { manifest: 0, download: 0 };
let validManifestAttempts = 0;
const server = createServer(
  { key: await readFile(tlsKey), cert: await readFile(ca) },
  (req, res) => {
    // Deliberately unavailable mock API, never a production service.
    if (req.url === '/stable.json') {
      requests.manifest++;
      if (mode === 'offline') return req.socket.destroy();
      if (mode === 'missing') {
        res.writeHead(404).end();
        return;
      }
      if (mode === 'valid') {
        validManifestAttempts++;
        if (validManifestAttempts === 1) return res.writeHead(503).end();
        // Reproduce a measured cold feed response longer than the old 3s cap.
        setTimeout(() => {
          if (!res.destroyed)
            res
              .writeHead(200, { 'content-type': 'application/json' })
              .end(JSON.stringify(manifest));
        }, 6000);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(manifest));
      return;
    }
    if (req.url !== `/fixture-${newVersion}.exe` || !artifact || !manifest)
      return req.socket.destroy();
    requests.download++;
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': manifest.bytes,
    });
    void (async () => {
      let first = true;
      for await (const bytes of createReadStream(artifact, { highWaterMark: 1024 * 1024 })) {
        if (first && mode === 'corrupt') bytes[0] ^= 0xff;
        first = false;
        if (res.destroyed) return;
        res.write(bytes);
        if (mode === 'valid') await delay(55); // actual downloaded bytes; slow enough to inspect UI
      }
      res.end();
    })().catch(() => res.destroy());
  },
);
await new Promise((resolveListen, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolveListen);
});
const origin = `https://127.0.0.1:${server.address().port}`;
const desktopEnv = {
  ...process.env,
  NODE_EXTRA_CA_CERTS: ca,
  TUX_SUPABASE_URL: origin,
  TUX_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_isolated_fixture_only',
  TUX_OPERATIONS_API_ORIGIN: origin,
  TUX_REQUIRE_PUBLIC_DEPLOYMENT: '1',
  TUX_UPDATE_MANIFEST_URL: `${origin}/stable.json`,
  TUX_UPDATE_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};
// No environment setting that disables verification is permitted, even in fixture.
assert.notEqual(desktopEnv.NODE_TLS_REJECT_UNAUTHORIZED, '0');
function fixtureVersion(version, env) {
  const value = JSON.parse(originalPackage);
  value.version = version;
  value.name = 'tux-operations-update-fixture';
  value.productName = appName;
  value.main = fixtureMain;
  const destination = join(root, `build-${version}`);
  return { value, destination, env };
}
async function build(version, env) {
  const { value, destination } = fixtureVersion(version, env);
  await writeFile(packagePath, JSON.stringify(value, null, 2) + '\n');
  // Renderer Catalog/CSP deliberately rejects ephemeral ports. The synthetic
  // image origin is a reserved, non-resolving HTTPS host; this fixture's
  // products have no image keys and Electron uses its native IPC clients.
  // Build the real renderer and native process separately so the native
  // updater and device transport retain the actual trusted loopback TLS
  // origin. Never relax the shipped renderer's production origin validator.
  const rendererImageOrigin = 'https://catalog-image.fixture.invalid';
  run(process.execPath, [npmCli, 'run', 'build:domain'], env);
  run(process.execPath, [npmCli, 'run', 'build', '-w', '@tux/operations'], {
    ...env,
    TUX_SUPABASE_URL: rendererImageOrigin,
  });
  const rendererHtml = await readFile('apps/operations/dist/index.html', 'utf8');
  assert.ok(rendererHtml.includes(rendererImageOrigin), 'Fixture renderer Catalog CSP missing');
  assert.ok(
    rendererHtml.includes('wss://catalog-image.fixture.invalid'),
    'Fixture renderer realtime CSP missing',
  );
  assert.ok(!rendererHtml.includes(origin), 'Loopback transport origin leaked into renderer CSP');
  run(process.execPath, [npmCli, 'run', 'build', '-w', '@tux/operations-desktop'], env);
  // Generated only in this CI workflow after Vite empties dist. No runtime
  // override or activation path is added to the shipped Operations source.
  await writeFile(fixtureMain, fixtureSource, { flag: 'wx' });
  run(
    process.execPath,
    [
      'node_modules/electron-builder/cli.js',
      '--win',
      'nsis',
      '--x64',
      '--publish',
      'never',
      `--config.productName=${appName}`,
      `--config.appId=${appId}`,
      `--config.directories.output=${destination}`,
      '--config.win.artifactName=fixture-${version}.${ext}',
    ],
    env,
  );
  const installer = join(destination, `fixture-${version}.exe`);
  assert.ok(existsSync(installer), 'Fixture installer missing');
  verifyFixtureAsar(join(destination, 'win-unpacked', 'resources', 'app.asar'), version);
  await rm(fixtureMain);
  return installer;
}
async function until(predicate, message, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  let last;
  do {
    try {
      if (await predicate()) return;
    } catch (error) {
      last = error;
    }
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(message, { cause: last });
}
async function pinWindow(application) {
  let page;
  await until(async () => {
    for (const candidate of application.windows()) {
      if (
        !candidate.isClosed() &&
        (await candidate.getByLabel(/Enter PIN to (Sign In|Start Day)/).isVisible())
      ) {
        page = candidate;
        return true;
      }
    }
    return false;
  }, 'PIN screen not reachable');
  return page;
}
let application;
async function open() {
  application = await electron.launch({
    executablePath: executable,
    timeout: 60_000,
    env: desktopEnv,
  });
  return application;
}
async function close() {
  if (application) {
    await application.close();
    application = null;
  }
}
function persisted(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    const tables = [
      'shops',
      'workers',
      'configuration_snapshots',
      'inventory_items',
      'business_days',
      'orders',
      'outbox_events',
    ];
    return Object.fromEntries(
      tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY ROWID`).all()]),
    );
  } finally {
    db.close();
  }
}
function installedProcesses() {
  return powershell(
    `@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TUX_FIXTURE_EXE }).Count`,
  );
}
function stopInstalled() {
  powershell(
    `Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TUX_FIXTURE_EXE } | Stop-Process -Force`,
  );
}
try {
  // Both builds contain the same tested source, different versions. Only the old
  // build has updater settings. The new build cannot chain to any feed.
  const old = await build(oldVersion, desktopEnv);
  const newEnv = { ...desktopEnv };
  delete newEnv.TUX_UPDATE_MANIFEST_URL;
  delete newEnv.TUX_UPDATE_PUBLIC_KEY;
  artifact = await build(newVersion, newEnv);
  await writeFile(packagePath, originalPackage);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(artifact)) hash.update(chunk);
  const fields = {
    version: newVersion,
    url: `${origin}/fixture-${newVersion}.exe`,
    bytes: (await stat(artifact)).size,
    sha256: hash.digest('hex'),
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
  manifest = {
    ...fields,
    signature: sign(null, signedUpdatePayload(fields), keys.privateKey).toString('base64'),
  };
  // Actual NSIS install of old package; use explicit fixture directory.
  run(old, ['/S', `/D=${installed}`], desktopEnv);
  assert.ok(existsSync(executable));
  // Never run an installed fixture if its package-level isolation is missing.
  verifyFixtureAsar(join(installed, 'resources', 'app.asar'), oldVersion);
  const first = await open();
  const firstPin = await pinWindow(first);
  await firstPin.screenshot({ path: join(output, '01-old-installed-pin.png') });
  const metadata = await first.evaluate(({ app }) => ({
    version: app.getVersion(),
    userData: app.getPath('userData'),
    packaged: app.isPackaged,
  }));
  assert.equal(metadata.version, oldVersion);
  assert.equal(metadata.packaged, true);
  assert.equal(
    await realpath(metadata.userData),
    await realpath(profile),
    'Refuse non-fixture profile',
  );
  assert.ok(requests.manifest > 0, 'Trusted local HTTPS never reached; no silent skip accepted');
  const database = join(metadata.userData, 'tux-operations-v2.sqlite3');
  await close();
  // Real validated fixture catalog, shop, workers, inventory; no private data.
  run(process.execPath, [npmCli, 'run', 'dev:provision', '--', '--database', database], desktopEnv);
  const before = persisted(database);
  assert.equal(before.shops.length, 1);
  assert.equal(before.workers.length, 2);
  assert.equal(before.configuration_snapshots.length, 1);
  assert.ok(before.inventory_items.length > 0);
  assert.equal(await canUpdateBeforeStartup(database), true);

  // Signed but corrupted bytes cannot be launched; the same old application
  // must return to the real PIN renderer and preserve the seeded DB.
  mode = 'corrupt';
  const downloadsBefore = requests.download;
  const corrupt = await open();
  await (
    await pinWindow(corrupt)
  ).screenshot({ path: join(output, '02-corrupt-fallback-pin.png') });
  assert.equal(await corrupt.evaluate(({ app }) => app.getVersion()), oldVersion);
  assert.equal(
    JSON.parse(await readFile(join(profile, 'updates', 'startup-status.json'), 'utf8')).status,
    'DOWNLOAD_FAILED',
  );
  assert.equal(requests.download, downloadsBefore + 1);
  await close();
  assert.deepEqual(persisted(database), before);
  assert.equal(existsSync(join(metadata.userData, 'updates', `attempt-${newVersion}`)), false);

  // Actual transport loss on the loopback HTTPS manifest request; old PIN
  // remains reachable and no extra installer download is attempted.
  mode = 'offline';
  const manifestBefore = requests.manifest;
  const offline = await open();
  await (
    await pinWindow(offline)
  ).screenshot({ path: join(output, '03-offline-fallback-pin.png') });
  assert.equal(await offline.evaluate(({ app }) => app.getVersion()), oldVersion);
  assert.equal(
    JSON.parse(await readFile(join(profile, 'updates', 'startup-status.json'), 'utf8')).status,
    'MANIFEST_UNAVAILABLE',
  );
  assert.ok(requests.manifest > manifestBefore);
  assert.equal(requests.download, downloadsBefore + 1);
  await close();
  assert.deepEqual(persisted(database), before);

  mode = 'valid';
  const upgrading = await open();
  const progress = await upgrading.firstWindow();
  await progress.getByRole('heading', { name: 'Checking for updates' }).waitFor();
  await progress.getByText('جارٍ التحقق من التحديثات').waitFor();
  assert.equal(await progress.getByLabel(/Enter PIN/).count(), 0);
  await progress.screenshot({ path: join(output, '04-cold-manifest-checking.png') });
  await progress.getByRole('heading', { name: 'Please wait, the system is updating' }).waitFor();
  assert.equal(validManifestAttempts, 2, 'Temporary manifest failure was not retried exactly once');
  await progress.getByText('برجاء الانتظار، جارٍ تحديث النظام').waitFor();
  assert.equal(await progress.getByLabel(/Enter PIN/).count(), 0);
  await progress.waitForFunction(() => {
    const n = document.querySelector('progress')?.value;
    return n > 0 && n < 100;
  });
  await progress.screenshot({ path: join(output, '04-actual-download-progress.png') });
  await upgrading.waitForEvent('close', { timeout: 240_000 });
  application = null;
  assert.equal(requests.download, downloadsBefore + 2);
  // NSIS --force-run must launch the actual new process, which only consumes
  // the attempt marker after successful database initialization.
  const attempt = join(metadata.userData, 'updates', `attempt-${newVersion}`);
  await until(
    () => !existsSync(attempt) && Number(installedProcesses()) > 0,
    'New installed version did not automatically restart and confirm initialization',
    180_000,
  );
  // Windows PE version resources have four numeric components; Electron's
  // package and app.getVersion() retain the exact three-component version.
  assert.equal(
    powershell('(Get-Item -LiteralPath $env:TUX_FIXTURE_EXE).VersionInfo.ProductVersion'),
    `${newVersion}.0`,
  );
  verifyFixtureAsar(join(installed, 'resources', 'app.asar'), newVersion);
  assert.deepEqual(persisted(database), before);
  const backupDirectory = join(metadata.userData, 'update-backups');
  const backups = (await readdir(backupDirectory)).filter((name) => name.endsWith('.backup'));
  assert.equal(backups.length, 1);
  assert.deepEqual(persisted(join(backupDirectory, backups[0])), before);
  stopInstalled();
  await until(() => Number(installedProcesses()) === 0, 'Fixture process did not stop');

  // Restart the actual new installed app with no active update feed or external
  // backend. Verify same profile, actual version, and PIN screen.
  const updated = await open();
  await (await pinWindow(updated)).screenshot({ path: join(output, '05-new-installed-pin.png') });
  assert.deepEqual(
    await updated.evaluate(({ app }) => ({
      version: app.getVersion(),
      userData: app.getPath('userData'),
    })),
    {
      version: newVersion,
      userData: metadata.userData,
    },
  );
  await close();
  assert.deepEqual(persisted(database), before);
  const result = {
    oldVersion,
    newVersion,
    realNsisUpgrade: true,
    trustedLocalHttps: true,
    corruptedDownloadRejected: true,
    transportOfflinePinReachable: true,
    coldManifest6SecondsAfterTransient503: true,
    bilingualCheckingObserved: true,
    typedFailureDiagnosticsVerified: true,
    automaticRestart: true,
    databasePreserved: true,
    standaloneBackupPreserved: true,
    requests,
    scope:
      'Synthetic Windows CI fixture; no production feed, physical hardware, Authenticode or power-loss proof',
  };
  await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(result);
} finally {
  await close().catch(() => {});
  stopInstalled();
  await writeFile(packagePath, originalPackage);
  await rm(fixtureMain, { force: true });
  server.closeAllConnections();
  server.close();
}
