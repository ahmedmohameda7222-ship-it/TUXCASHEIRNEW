// Run after building each app. Disposable local HTTP only; external requests blocked.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from '@playwright/test';

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};
const listen = async (handler) => {
  const server = createServer(handler);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
};
const urls = [];
let browser;
try {
  for (const app of ['admin', 'operations', 'menu']) {
    const config = JSON.parse(await readFile(`apps/${app}/vercel.json`, 'utf8'));
    const baseline =
      app === 'admin'
        ? config.routes[0].headers
        : Object.fromEntries(config.headers[0].headers.map(({ key, value }) => [key, value]));
    const dist = resolve(`apps/${app}/dist`);
    const target = await listen(async (req, res) => {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      if (path.startsWith('/api/')) {
        res.writeHead(503, { 'content-type': 'application/json', ...baseline }).end('{}');
        return;
      }
      let file = resolve(join(dist, path.replace(/^\//, '')));
      if (!file.startsWith(dist + sep)) file = join(dist, 'index.html');
      try {
        let bytes;
        try {
          bytes = await readFile(file);
        } catch {
          file = join(dist, 'index.html');
          bytes = await readFile(file);
        }
        const exact = app === 'menu' ? config.headers.find((rule) => rule.source === path) : null;
        res
          .writeHead(200, {
            ...baseline,
            ...(exact
              ? Object.fromEntries(exact.headers.map(({ key, value }) => [key, value]))
              : {}),
            'content-type': contentTypes[extname(file)] ?? 'application/octet-stream',
          })
          .end(bytes);
      } catch {
        res.writeHead(500).end();
      }
    });
    urls.push({ ...target, app });
  }
  const attacker = await listen((req, res) => {
    const app = new URL(req.url, 'http://127.0.0.1').searchParams.get('app');
    const origin = urls.find((item) => item.app === app)?.origin;
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<iframe src="${origin}/"></iframe>`);
  });
  urls.push(attacker);
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  const context = await browser.newContext({
    geolocation: { latitude: 29.96, longitude: 31.29 },
    permissions: ['geolocation'],
  });
  await context.route('**/*', (route) =>
    urls.some(({ origin }) =>
      route
        .request()
        .url()
        .startsWith(origin + '/'),
    )
      ? route.continue()
      : route.abort(),
  );
  const page = await context.newPage();
  for (const { app, origin } of urls.filter((item) => item.app)) {
    const response = await page.goto(origin + '/');
    assert.equal(response.headers()['x-frame-options'], 'DENY');
    assert.equal(response.headers()['x-content-type-options'], 'nosniff');
    await page.locator('#root > *').first().waitFor({ state: 'attached' });
    // Real Chromium evaluates response header, not a string-only assertion.
    const behavior = await page.evaluate(async () => {
      const script = document.createElement('script');
      script.textContent = 'window.__securityTestInlineExecuted=true';
      document.body.append(script);
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', '');
      const loaded = new Promise((ok) => frame.addEventListener('load', ok, { once: true }));
      frame.srcdoc = '<p>Receipt preview</p>';
      document.body.append(frame);
      await loaded;
      return {
        inlineExecuted: Boolean(window.__securityTestInlineExecuted),
        location: document.featurePolicy.allowsFeature('geolocation'),
        microphone: document.featurePolicy.allowsFeature('microphone'),
        camera: document.featurePolicy.allowsFeature('camera'),
      };
    });
    assert.deepEqual(behavior, {
      inlineExecuted: false,
      location: app !== 'admin',
      microphone: app === 'operations',
      camera: false,
    });
    const blocked = page.waitForEvent('console', {
      predicate: (message) =>
        /Refused to frame|Framing .*violates.*frame-ancestors/i.test(message.text()),
      timeout: 10000,
    });
    await page.goto(attacker.origin + '/?app=' + app);
    await blocked;
    console.log(
      `${app}: actual bundle rendered, inline script denied, sandbox preview loads, permissions correct, third-party framing denied`,
    );
  }
  const menu = urls.find((item) => item.app === 'menu');
  for (const path of ['/account/email-action', '/account/google']) {
    const res = await page.goto(menu.origin + path);
    assert.equal(res.headers()['cache-control'], 'no-store');
    assert.equal(res.headers()['referrer-policy'], 'no-referrer');
    assert.equal(res.headers()['x-robots-tag'], 'noindex, nofollow');
    assert.equal(res.headers()['x-frame-options'], 'DENY');
  }
  console.log('Exact Menu callback policies retained.');
} finally {
  await browser?.close();
  await Promise.all(urls.map(({ server }) => new Promise((ok) => server.close(ok))));
}
