// Disposable hosted Windows QA only; use actual immutable published installer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from '@playwright/test';
import { extractFile, uncache } from '@electron/asar';
import { downloadPriorInstaller, STABLE_URL } from './windows-public-update-baseline.mjs';
import { validateUpdateManifest } from '../apps/operations-desktop/src/main/startupUpdater.ts';
import { canUpdateBeforeStartup } from '../apps/operations-desktop/src/main/startupUpdateDatabase.ts';

assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const approved = {
  version: '0.1.15',
  sha256: 'd4a89761f08cdab7014d098e0f6420ce56559cb584ebb3e5821242a9edf79c3c',
  bytes: 105225024,
};
const root = await mkdtemp(join(process.env.RUNNER_TEMP, 'tux-current-v15-'));
const output = resolve('test-results/windows-public-current');
await mkdir(output, { recursive: true });
const install = join(root, 'installed');
const exe = join(install, 'TUX Operations.exe');
const profile = join(process.env.APPDATA, 'tux-v2');
assert.ok(!existsSync(profile), 'Refuse an existing profile');
assert.ok(
  (await realpath(process.env.APPDATA))
    .toLowerCase()
    .startsWith((await realpath(process.env.USERPROFILE)).toLowerCase() + '\\'),
);
const publicKey = (await readFile('deployments/windows-update-public.pem', 'utf8')).trim();
const response = await fetch(STABLE_URL, {
  redirect: 'error',
  credentials: 'omit',
  cache: 'no-store',
  signal: AbortSignal.timeout(15000),
});
assert.ok(response.ok);
const m = validateUpdateManifest(
  await response.json(),
  { manifestUrl: STABLE_URL, publicKey },
  '0.0.0',
  Math.floor(Date.now() / 1000),
);
assert.deepEqual({ version: m?.version, sha256: m?.sha256, bytes: m?.bytes }, approved);
const installer = join(root, 'verified-v15.exe');
console.log('Verified exact live signed manifest. Downloading immutable installer.');
await downloadPriorInstaller(approved, installer);
console.log('Verified installer bytes. Installing in disposable runner.');
const installed = spawnSync(installer, ['/S', `/D=${install}`], {
  windowsHide: true,
  stdio: 'inherit',
});
assert.equal(installed.status, 0);
uncache(join(install, 'resources', 'app.asar'));
const metadata = JSON.parse(
  extractFile(join(install, 'resources', 'app.asar'), 'package.json').toString('utf8'),
);
assert.equal(metadata.version, approved.version);
assert.equal(metadata.name, 'tux-v2');
const diagnosticPath = join(profile, 'updates', 'startup-status.json');
let application;
let previous;
const results = [];
try {
  for (let attempt = 1; attempt <= 2; attempt++) {
    console.log('Launching current-version startup', attempt);
    if (attempt === 2)
      assert.equal(await canUpdateBeforeStartup(join(profile, 'tux-operations-v2.sqlite3')), true);
    application = await electron.launch({ executablePath: exe, timeout: 60000 });
    let pin;
    let checkingObserved = false;
    const end = Date.now() + 60000;
    while (!pin && Date.now() < end) {
      for (const candidate of application.windows()) {
        if (candidate.isClosed()) continue;
        try {
          if (
            !checkingObserved &&
            (await candidate.getByRole('heading', { name: 'Checking for updates' }).isVisible())
          ) {
            await candidate.screenshot({ path: join(output, `0${attempt}-checking.png`) });
            checkingObserved = true;
          }
          if (await candidate.getByLabel(/Enter PIN to (Sign In|Start Day)/).isVisible()) {
            pin = candidate;
            break;
          }
        } catch (e) {
          if (!candidate.isClosed() && !/closed|Target page/i.test(String(e))) throw e;
        }
      }
      if (!pin) await delay(200);
    }
    assert.ok(pin && !pin.isClosed(), 'Actual PIN window not reachable after update checking');
    const actual = await application.evaluate(({ app }) => ({
      version: app.getVersion(),
      packaged: app.isPackaged,
      userData: app.getPath('userData'),
    }));
    assert.equal(actual.version, approved.version);
    assert.equal(actual.packaged, true);
    assert.equal(await realpath(actual.userData), await realpath(profile));
    const diagnostic = JSON.parse(await readFile(diagnosticPath, 'utf8'));
    assert.equal(diagnostic.version, approved.version);
    assert.equal(diagnostic.status, 'CURRENT');
    if (previous) assert.ok(Date.parse(diagnostic.checkedAt) > Date.parse(previous.checkedAt));
    previous = diagnostic;
    assert.equal(existsSync(join(profile, 'updates', `attempt-${approved.version}`)), false);
    for (const candidate of application.windows())
      if (!candidate.isClosed())
        assert.equal(
          await candidate.getByRole('heading', { name: 'Checking for updates' }).isVisible(),
          false,
        );
    await pin.screenshot({ path: join(output, `0${attempt}-pin.png`) });
    results.push({
      attempt,
      actualVersion: actual.version,
      checkingObserved,
      currentDiagnostic: diagnostic.status,
      pinReachable: true,
    });
    console.log(results.at(-1));
    await application.close();
    application = undefined;
  }
  await writeFile(
    join(output, 'result.json'),
    JSON.stringify({ approved, normalCurrentVersionStarts: results }, null, 2) + '\n',
  );
} finally {
  await application?.close().catch(() => {});
}
