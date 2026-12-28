import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Real service-worker installation/activation on a disposable local origin.
// The fixture-specific immutable chunk is removed from the network on deployment.
const root = resolve('apps/admin/dist');
let server: Server;
let origin: string;
let version = 'one';
const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let savedZone: Record<string, unknown> | undefined;
let holdSave = false;
let releaseSave: (() => void) | undefined;
const session = {
  principal: {
    employeeId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    businessId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    role: 'OWNER',
    permissions: ['delivery.view', 'delivery.manage'],
    shopIds: [shopId],
    shopSummaries: [{ id: shopId, name: 'TUX', active: true, temporaryClosed: false }],
  },
  csrfToken: 'd'.repeat(64),
};

const shell = (v: string, original: string) =>
  original.replace('</head>', `<meta name="fixture-release" content="${v}"></head>`);
const worker = (v: string, original: string) =>
  original
    .replace(/([a-f0-9]{64})/, `${v}-build`)
    .replace(
      /const ASSETS = (\[.*\]);/,
      (_all, list: string) =>
        `const ASSETS = ${JSON.stringify([...(JSON.parse(list) as string[]), `/assets/old-${v}-hash.js`])};`,
    );

test.beforeAll(async () => {
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  const sw = await readFile(resolve(root, 'admin-sw.js'), 'utf8');
  server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    res.setHeader('Cache-Control', 'no-store');
    if (path === '/admin-sw.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(worker(version, sw));
      return;
    }
    if (req.headers.cookie?.includes('fixture-owner=1')) {
      if (
        path === '/api/admin/session' &&
        req.url === '/api/admin/session' &&
        req.method === 'GET'
      ) {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(session));
        return;
      }
      if (path === '/api/admin/delivery') {
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'POST') {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const command = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
          if (holdSave)
            await new Promise<void>((done) => {
              releaseSave = done;
            });
          savedZone = {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            shopId,
            name: command.name,
            feeMinor: command.feeMinor,
            active: command.active,
            version: 1,
            boundary: null,
          };
          res.end(JSON.stringify({ ok: true, version: 1, zoneId: savedZone.id }));
          return;
        }
        res.end(JSON.stringify({ shopId, zones: savedZone ? [savedZone] : [] }));
        return;
      }
    }
    if (path.startsWith('/api/')) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthenticated' }));
      return;
    }
    if (path.startsWith('/assets/old-')) {
      if (path !== `/assets/old-${version}-hash.js`) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader('Content-Type', 'text/javascript');
      res.end(`export default '${version}';`);
      return;
    }
    if (!path.includes('.') || path === '/index.html') {
      res.setHeader('Content-Type', 'text/html');
      res.end(shell(version, html));
      return;
    }
    try {
      const file = await readFile(resolve(root, `.${path}`));
      const mime = path.endsWith('.js')
        ? 'text/javascript'
        : path.endsWith('.css')
          ? 'text/css'
          : path.endsWith('.png')
            ? 'image/png'
            : path.endsWith('.svg')
              ? 'image/svg+xml'
              : 'application/octet-stream';
      res.setHeader('Content-Type', mime);
      res.end(file);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('test server unavailable');
  origin = `http://127.0.0.1:${address.port}`;
});
test.beforeEach(() => {
  version = 'one';
  savedZone = undefined;
  holdSave = false;
  releaseSave = undefined;
});
test.afterEach(() => {
  releaseSave?.();
});
test.afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});

test('safe explicit PWA update leaves other editor intact, old static assets usable and private API uncached', async ({
  context,
  page,
}) => {
  await page.goto(origin);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Enter PIN' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await other.goto(origin);
  await expect(other.getByRole('heading', { name: 'Enter PIN' })).toBeVisible();
  await other.getByLabel('PIN', { exact: true }).fill('1234');
  version = 'two';
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
  await expect(page.getByRole('button', { name: 'Update now' })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Update now' })).toBeVisible();
  await other.getByRole('button', { name: 'Update now' }).click();
  await expect(other.getByText('Finish your current work before updating.')).toBeVisible();
  await expect(other.getByLabel('PIN', { exact: true })).toHaveValue('1234');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Update now' }).click();
  await expect(page.getByText('Reconnect to update TUX Admin.')).toBeVisible();
  await expect(page.locator('meta[name=fixture-release]')).toHaveAttribute('content', 'one');
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Update now' }).click();
  await expect(page.getByRole('button', { name: 'Reload this window' })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Reload this window' })).toBeVisible();
  await expect(other.getByLabel('PIN', { exact: true })).toHaveValue('1234');
  await context.setOffline(true);
  expect(
    await other.evaluate(async () => (await fetch('/assets/old-one-hash.js')).text()),
  ).toContain("'one'");
  expect(await other.evaluate(async () => Boolean(await caches.match('/api/admin/session')))).toBe(
    false,
  );
  const offline = await context.newPage();
  await offline.goto(origin);
  await expect(offline.locator('meta[name=fixture-release]')).toHaveAttribute('content', 'two');
  await expect(offline.getByRole('heading', { name: 'Connection unavailable' })).toBeVisible();
  await offline.close();
  await context.setOffline(false);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reload this window' }).click();
  await expect(page.locator('meta[name=fixture-release]')).toHaveAttribute('content', 'two');
  await expect(other.locator('meta[name=fixture-release]')).toHaveAttribute('content', 'one');
  await other.getByRole('button', { name: 'Reload this window' }).click();
  await expect(other.getByText('Finish your current work before updating.')).toBeVisible();
  await expect(other.getByLabel('PIN', { exact: true })).toHaveValue('1234');
  await other.getByLabel('PIN', { exact: true }).clear();
  other.once('dialog', (dialog) => dialog.accept());
  await other.getByRole('button', { name: 'Reload this window' }).click();
  await expect(other.locator('meta[name=fixture-release]')).toHaveAttribute('content', 'two');
});

test('authenticated mobile delivery draft and pending save survive another window activation', async ({
  context,
  page,
}) => {
  await context.addCookies([{ name: 'fixture-owner', value: '1', url: origin }]);
  await page.goto(`${origin}/delivery`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Delivery', exact: true })).toBeVisible();
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await other.clock.install();
  await other.goto(`${origin}/delivery`);
  await other.getByRole('button', { name: 'Add zone' }).click();
  await other.getByLabel('Zone name').fill('Unsaved zone');
  await other.getByLabel('Delivery fee (EGP)').fill('27.50');
  version = 'two';
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
  await expect(page.getByRole('button', { name: 'Update now' })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Update now' })).toBeVisible();
  // The previous notification expired after 12 seconds; verify persistence.
  await page.waitForTimeout(13_000);
  await page.getByRole('button', { name: 'Update now' }).click();
  await expect(other.getByRole('button', { name: 'Reload this window' })).toBeVisible();
  await other.getByRole('button', { name: 'Reload this window' }).click();
  await expect(other.getByText('Finish your current work before updating.')).toBeVisible();
  await expect(other.getByLabel('Zone name')).toHaveValue('Unsaved zone');
  await expect(other.getByLabel('Delivery fee (EGP)')).toHaveValue('27.50');
  expect(await other.evaluate(async () => Boolean(await caches.match('/api/admin/session')))).toBe(
    false,
  );
  await other.screenshot({ path: test.info().outputPath('mobile-dirty-update-preserved.png') });
  const notice = other.locator('[data-sonner-toast]').filter({ hasText: 'New version ready' });
  await notice.getByRole('button', { name: 'Close toast' }).click();
  await expect(other.getByRole('button', { name: 'Reload this window' })).toHaveCount(0);
  await expect(other.getByLabel('Zone name')).toHaveValue('Unsaved zone');
  // Deliberate dismissal is temporary; the foreground update check reoffers it.
  await other.bringToFront();
  await other.clock.fastForward(6 * 60_000);
  await expect(other.getByRole('button', { name: 'Reload this window' })).toBeVisible();
  holdSave = true;
  await other.getByRole('button', { name: 'Save zone' }).click();
  await expect.poll(() => Boolean(releaseSave)).toBe(true);
  await other.getByRole('button', { name: 'Reload this window' }).click();
  await expect(other.getByText('Finish your current work before updating.')).toBeVisible();
  expect(savedZone).toBeUndefined();
  releaseSave?.();
  await expect(other.getByRole('button', { name: /Unsaved zone/ })).toBeVisible();
  other.once('dialog', (dialog) => dialog.accept());
  await other.getByRole('button', { name: 'Reload this window' }).click();
  await expect(other.locator('meta[name=fixture-release]')).toHaveAttribute('content', 'two');
  await expect(other.getByRole('button', { name: /Unsaved zone/ })).toBeVisible();
  await expect(other.getByText('27.50 EGP')).toBeVisible();
  await other.screenshot({ path: test.info().outputPath('mobile-saved-after-update.png') });
  await expect(page.locator('meta[name=fixture-release]')).toHaveAttribute('content', 'one');
});
