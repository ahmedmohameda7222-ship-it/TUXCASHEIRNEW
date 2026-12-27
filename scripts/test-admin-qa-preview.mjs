import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'apps/admin/dist'),
  qa = join(root, 'android/admin/app/src/debug/assets/qa');
const routes = JSON.parse(await readFile(join(qa, 'routes.json'), 'utf8'));
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
const missing = new Set();
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost'),
    path = url.pathname;
  if (path.startsWith('/api/')) {
    if (req.method !== 'GET') {
      res.writeHead(403, { 'content-type': 'application/json' });
      return res.end('{"error":"QA preview is read only"}');
    }
    let key = path;
    for (const param of ['view', 'area', 'orderId', 'customerId', 'employeeId']) {
      const value = url.searchParams.get(param);
      if (value !== null) key += '|' + param + '=' + value;
    }
    const fixture = routes[key];
    if (!fixture) {
      missing.add(key);
      res.writeHead(503, { 'content-type': 'application/json' });
      return res.end('{"error":"No sample available in this QA preview"}');
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(await readFile(join(qa, fixture + '.json')));
  }
  try {
    const staticPath = extname(path) ? path : '/index.html';
    assert(!staticPath.includes('..'));
    const bytes = await readFile(join(dist, staticPath));
    res.writeHead(200, {
      'content-type': types[extname(staticPath)] ?? 'application/octet-stream',
    });
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch(
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
    : {},
);
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const cases = [
    ['/', 'EGP 1,550.00'],
    ['/orders?period=all', '#102'],
    ['/catalog/products', 'Sample Smash Burger'],
    ['/inventory', 'Sample beef'],
    ['/purchasing', 'No matching purchases'],
    ['/customers', 'Sample customer'],
    ['/finance', 'InstaPay'],
    ['/finance/expenses', 'Sample cleaning'],
    ['/finance/reconciliation', 'InstaPay'],
    ['/staff', 'Sample employee'],
    ['/delivery', 'Sample delivery zone'],
    ['/reports', 'EGP 1,550.00'],
    ['/whatsapp', 'Not connected'],
  ];
  for (const [path, label] of cases) {
    await page.goto(origin + path);
    if (path === '/catalog/products')
      await page.getByRole('button', { name: /TUX Burger/ }).click();
    await page
      .getByText(label, { exact: false })
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 8000 })
      .catch(async (error) => {
        console.error(path, await page.locator('body').innerText(), errors, [...missing]);
        throw error;
      });
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow ' + path,
    );
    console.log('QA sample route PASS ' + path);
  }
  assert.equal(errors.length, 0, errors.join('\n'));
  const post = await page.evaluate(() =>
    fetch('/api/admin/finance', { method: 'POST', body: '{}' }).then((r) => r.status),
  );
  assert.equal(post, 403);
  console.log(
    'QA mutations rejected; uncovered nonessential fixture GETs: ' + JSON.stringify([...missing]),
  );
  await ctx.close();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
