import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Real service-worker installation/activation on a disposable local origin.
// Each deployment removes the other version's assets from the network.
const root = resolve('apps/admin/dist');
let server: Server;
let origin: string;
let version = 'one';
const shell = (v: string, original: string) =>
  original.replace('</head>', `<meta name="fixture-release" content="${v}"></head>`);
const worker = (v: string, original: string) =>
  original
    .replace(/tux-admin-static-/, 'tux-admin-static-')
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
