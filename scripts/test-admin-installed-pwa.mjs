import { chromium, webkit, devices } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
const dist = fileURLToPath(new URL('../apps/admin/dist/', import.meta.url));
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
let apiReads = 0;
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/api/')) {
    apiReads++;
    res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end('{"error":"admin_session_required"}');
  }
  const path = extname(pathname) ? pathname : '/index.html';
  try {
    assert(!path.includes('..'));
    const bytes = await readFile(join(dist, path));
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port,
  url = 'http://127.0.0.1:' + port;
const kind = process.env.TUX_PWA_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const browser = await (kind === 'webkit' ? webkit : chromium).launch(
  kind === 'chromium' && process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
    : {},
);
try {
  const ctx = await browser.newContext(devices[kind === 'webkit' ? 'iPhone 13' : 'Galaxy S9+']);
  const page = await ctx.newPage();
  const login = page
    .getByRole('heading', { name: /sign in|welcome|admin access|enter pin/i })
    .first();
  await page.goto(url + '/orders');
  await login.waitFor({ timeout: 15000 });
  const ready = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (reg.active?.state !== 'activated')
      await new Promise((resolve) =>
        reg.active.addEventListener('statechange', resolve, { once: true }),
      );
    return reg.active?.state;
  });
  assert.equal(ready, 'activated');
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const result = await page.evaluate(async () => {
    const keys = (await caches.keys()).filter((key) => key.startsWith('tux-admin-static-'));
    const entries = await (await caches.open(keys[0])).keys();
    const manifest = await fetch('/manifest.webmanifest').then((r) => r.json());
    return { paths: entries.map((x) => new URL(x.url).pathname), keys, manifest };
  });
  assert.equal(result.keys.length, 1);
  assert(
    result.paths.includes('/index.html') && result.paths.some((x) => x.startsWith('/assets/')),
  );
  assert(result.paths.every((x) => !x.startsWith('/api/')));
  assert.equal(result.manifest.display, 'standalone');
  assert(result.manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  const priorReads = apiReads;
  // WebKit's offline toggle intercepts navigation before service-worker dispatch;
  // drop the actual localhost endpoint instead for its real connection failure.
  if (kind === 'webkit') await new Promise((resolve) => server.close(resolve));
  else await ctx.setOffline(true);
  await page.goto(url + '/inventory');
  await page.getByRole('heading', { name: 'Connection unavailable' }).waitFor();
  assert.equal(apiReads, priorReads);
  assert.equal(new URL(page.url()).pathname, '/inventory');
  if (kind === 'webkit') await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  else await ctx.setOffline(false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await login.waitFor();
  assert.equal(new URL(page.url()).pathname, '/inventory');
  assert(apiReads > priorReads);
  console.log(
    kind +
      ' installed shell, manifest, static-only cache, offline cold deep-link, reconnect: PASS; ' +
      result.paths.length +
      ' public assets',
  );
  await ctx.close();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
