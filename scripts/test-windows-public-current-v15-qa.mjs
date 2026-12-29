// Disposable hosted Windows QA only; use actual immutable published installer.
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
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
  timeout: 60000,
});
assert.equal(installed.status, 0);
uncache(join(install, 'resources', 'app.asar'));
const metadata = JSON.parse(
  extractFile(join(install, 'resources', 'app.asar'), 'package.json').toString('utf8'),
);
assert.equal(metadata.version, approved.version);
assert.equal(metadata.name, 'tux-v2');
const diagnosticPath = join(profile, 'updates', 'startup-status.json');
let child;
let browser;
let previous;
const results = [];
async function unusedLoopbackPort() {
  const listener = createServer();
  await new Promise((ok, fail) => {
    listener.once('error', fail);
    listener.listen(0, '127.0.0.1', ok);
  });
  const port = listener.address().port;
  await new Promise((ok) => listener.close(ok));
  return port;
}
async function status() {
  try {
    const d = JSON.parse(await readFile(diagnosticPath, 'utf8'));
    return { version: d.version, status: d.status, checkedAt: d.checkedAt };
  } catch {
    return null;
  }
}
async function stop() {
  if (browser) {
    await Promise.race([browser.close().catch(() => {}), delay(3000)]);
    browser = undefined;
  }
  if (child) {
    const p = spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:TUX_TEST_EXE } | Stop-Process -Force',
      ],
      { env: { ...process.env, TUX_TEST_EXE: exe }, windowsHide: true, timeout: 10000 },
    );
    assert.equal(p.status, 0);
    child = undefined;
  }
}
try {
  for (let attempt = 1; attempt <= 2; attempt++) {
    console.log('Launching ordinary native process', attempt);
    if (attempt === 2)
      assert.equal(await canUpdateBeforeStartup(join(profile, 'tux-operations-v2.sqlite3')), true);
    const port = await unusedLoopbackPort();
    // In this disposable runner only: ordinary app process, optional loopback
    // renderer CDP access. No Playwright Electron launch/Node inspector.
    child = spawn(
      exe,
      [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'],
      { windowsHide: false, stdio: 'ignore' },
    );
    let exit;
    child.once('exit', (code, signal) => {
      exit = { code, signal };
    });
    child.once('error', (error) => {
      exit = { error: error.code };
    });
    const endpoint = `http://127.0.0.1:${port}`;
    const end = Date.now() + 60000;
    let mainTarget = false;
    let checkingTarget = false;
    let diagnostic = null;
    while (Date.now() < end) {
      diagnostic = await status();
      try {
        const res = await fetch(endpoint + '/json/list', {
          signal: AbortSignal.timeout(1000),
          redirect: 'error',
        });
        const targets = await res.json();
        if (targets.some((t) => t.type === 'page' && String(t.url).startsWith('data:text/html')))
          checkingTarget = true;
        if (
          targets.some(
            (t) =>
              t.type === 'page' &&
              String(t.url).startsWith('file:') &&
              String(t.url).includes('/apps/operations/dist/index.html'),
          )
        )
          mainTarget = true;
      } catch {
        /* endpoint not ready */
      }
      if (mainTarget && diagnostic?.status === 'CURRENT' && diagnostic.version === approved.version)
        break;
      if (exit) break;
      await delay(250);
    }
    const observation = { attempt, mainTarget, checkingTarget, diagnostic, exit: exit ?? null };
    console.log('Ordinary process observation:', observation);
    await writeFile(
      join(output, `0${attempt}-observation.json`),
      JSON.stringify(observation, null, 2) + '\n',
    );
    assert.equal(mainTarget, true, 'Ordinary native process never opened the Operations renderer');
    assert.equal(diagnostic?.status, 'CURRENT');
    assert.equal(diagnostic?.version, approved.version);
    if (previous) assert.ok(Date.parse(diagnostic.checkedAt) > Date.parse(previous.checkedAt));
    previous = diagnostic;
    // Attach only after the actual PIN renderer target exists; this is not
    // bound to the transient Electron BrowserWindow at launch.
    browser = await chromium.connectOverCDP(endpoint, { timeout: 10000 });
    const pages = browser.contexts().flatMap((c) => c.pages());
    const pin = pages.find(
      (p) => p.url().startsWith('file:') && p.url().includes('/apps/operations/dist/index.html'),
    );
    assert.ok(pin);
    await pin.getByLabel(/Enter PIN to (Sign In|Start Day)/).waitFor({ timeout: 15000 });
    assert.equal(existsSync(join(profile, 'updates', `attempt-${approved.version}`)), false);
    assert.equal(
      pages.some((p) => !p.isClosed() && p.url().startsWith('data:text/html')),
      false,
    );
    await pin.screenshot({ path: join(output, `0${attempt}-pin.png`), timeout: 10000 });
    results.push({ ...observation, pinReachable: true });
    console.log('Actual ordinary startup PIN verified.');
    await stop();
    await delay(1000);
  }
  await writeFile(
    join(output, 'result.json'),
    JSON.stringify({ approved, normalCurrentVersionStarts: results }, null, 2) + '\n',
  );
} finally {
  await stop().catch(() => {});
}
