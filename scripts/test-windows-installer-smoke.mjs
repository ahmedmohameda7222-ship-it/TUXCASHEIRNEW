import { _electron as electron } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const executablePath = process.env.TUX_WINDOWS_SMOKE_EXECUTABLE;
if (!executablePath || !existsSync(executablePath))
  throw new Error('Installed Windows executable missing.');
const application = await electron.launch({ executablePath, timeout: 60000 });
try {
  const page = await application.firstWindow({ timeout: 60000 });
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
    isPackaged: app.isPackaged,
  }));
  if (!metadata.isPackaged || !/^\d+\.\d+\.\d+$/.test(metadata.version))
    throw new Error('Unexpected packaged application metadata.');
  if (!existsSync(join(metadata.userData, 'tux-operations-v2.sqlite3')))
    throw new Error('Durable local database was not created.');
  await page.screenshot({ path: 'test-results/windows-installed-pin.png' });
  console.log(
    'Installed Windows application launched, local SQLite created, PIN-only screen verified.',
  );
} finally {
  await application.close();
}
