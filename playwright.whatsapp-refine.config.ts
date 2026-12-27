import { defineConfig } from '@playwright/test';
const port = process.env['TUX_WHATSAPP_E2E_PORT'] ?? '4326';
const url = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: './e2e',
  testMatch: /whatsapp-inbox\.e2e\.ts/,
  timeout: 90000,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: url,
    browserName: 'chromium',
    headless: true,
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    ...(process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH']
      ? { launchOptions: { executablePath: process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'] } }
      : {}),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'mobile-browser-fallback' },
    {
      name: 'desktop-browser-fallback',
      use: { viewport: { width: 1440, height: 960 }, hasTouch: false },
    },
    {
      name: 'mobile-tablet-browser-fallback',
      use: { viewport: { width: 768, height: 1024 }, hasTouch: true },
    },
  ],
  webServer: {
    command:
      'npm run build -w @tux/operations -- --mode e2e-browser-fallback && node e2e/whatsappFakeServer.mjs',
    url,
    timeout: 120000,
    reuseExistingServer: false,
    env: { TUX_WHATSAPP_E2E_PORT: port, TUX_E2E_BROWSER_FALLBACK: '1' },
  },
});
