import { _electron as electron } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const executablePath = process.env.TUX_WINDOWS_SMOKE_EXECUTABLE;
if (!executablePath || !existsSync(executablePath))
  throw new Error('Installed Windows executable missing.');
const expectedVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  .version;
const expectedRendererPath = resolve(
  dirname(executablePath),
  'resources',
  'app.asar',
  'apps',
  'operations',
  'dist',
  'index.html',
);
const sameInstalledPath = (left, right) =>
  resolve(left).toLowerCase() === resolve(right).toLowerCase();
function windowKind(page) {
  if (page.isClosed()) return 'closed';
  const address = page.url();
  if (address.startsWith('data:text/html')) return 'startup notice';
  if (!address.startsWith('file:')) return address === 'about:blank' ? 'blank' : 'other';
  try {
    const url = new URL(address);
    if (!url.search && !url.hash && sameInstalledPath(fileURLToPath(url), expectedRendererPath))
      return 'installed Operations renderer';
  } catch {
    // Invalid file address cannot be the installed renderer.
  }
  return 'other file';
}

const application = await electron.launch({ executablePath, timeout: 60000 });
const observed = new Map();
function observe(page) {
  const prior = observed.get(page);
  const kind = windowKind(page);
  if (!prior || prior.kind !== kind) {
    const id = prior?.id ?? observed.size + 1;
    observed.set(page, { id, kind });
    console.log(`[installed PIN smoke] window ${id}: ${kind}`);
  }
}
function track(page) {
  observe(page);
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) observe(page);
  });
  page.on('close', () => observe(page));
}
application.on('window', track);
for (const page of application.windows()) track(page);

try {
  // A feed-enabled startup can open a separate update-check/updated notice
  // before the real file renderer. Bind only the installed renderer, not the
  // first BrowserWindow. Keep the existing PIN visibility gate below.
  const deadline = Date.now() + 60000;
  let page;
  do {
    const windows = application.windows();
    for (const candidate of windows) observe(candidate);
    page = windows.find((candidate) => windowKind(candidate) === 'installed Operations renderer');
    if (page) break;
    await delay(100);
  } while (Date.now() < deadline);
  if (!page) throw new Error('The installed Operations renderer did not open within 60 seconds.');

  await page.getByRole('heading', { name: 'TUX Operations' }).waitFor({ timeout: 30000 });
  await page.getByLabel('Enter PIN to Sign In').waitFor();
  if (await page.getByText('Device enrollment code').count())
    throw new Error('Legacy setup appeared.');
  if (await page.getByRole('combobox', { name: 'Branch' }).count())
    throw new Error('Branch selector appeared.');
  await page.getByAltText('TUX', { exact: true }).waitFor();
  await page.waitForFunction(() =>
    [...document.images].every((img) => img.complete && img.naturalWidth > 0),
  );
  const metadata = await application.evaluate(({ app }) => ({
    version: app.getVersion(),
    userData: app.getPath('userData'),
    executable: app.getPath('exe'),
    isPackaged: app.isPackaged,
  }));
  if (
    !metadata.isPackaged ||
    !/^\d+\.\d+\.\d+$/.test(metadata.version) ||
    metadata.version !== expectedVersion ||
    !sameInstalledPath(metadata.executable, executablePath)
  )
    throw new Error('Unexpected packaged application metadata.');
  if (!existsSync(join(metadata.userData, 'tux-operations-v2.sqlite3')))
    throw new Error('Durable local database was not created.');
  await page.screenshot({ path: 'test-results/windows-installed-pin.png' });
  console.log(
    `Installed Windows application ${metadata.version} launched, local SQLite created, PIN-only screen verified.`,
  );
} catch (error) {
  // Retain every open window's synthetic runner screenshot and safe stage
  // label so a real rendering/startup failure is not mistaken for a notice.
  for (const page of application.windows()) {
    observe(page);
    if (page.isClosed()) continue;
    const { id, kind } = observed.get(page);
    try {
      await page.screenshot({
        path: `test-results/windows-installed-pin-failed-window-${id}.png`,
        timeout: 3000,
      });
      console.log(`[installed PIN smoke] failed window ${id}: ${kind}; screenshot captured`);
    } catch {
      console.log(`[installed PIN smoke] failed window ${id}: ${kind}; screenshot unavailable`);
    }
  }
  throw error;
} finally {
  await application.close();
}
