import { defineConfig } from '@playwright/test';
const base = Number(process.env['TUX_VISUAL_PORT_BASE'] ?? 4251);
const origin = (offset: number) => `http://127.0.0.1:${base + offset}`;
const chrome = process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'];
export default defineConfig({
  testDir: './e2e',
  testMatch: /ui-redesign-visual\.spec\.ts/,
  timeout: 180_000,
  workers: 1,
  reporter: 'line',
  outputDir: process.env['TUX_VISUAL_RESULTS'] ?? 'test-results/ui-redesign-visual',
  use: { headless: true, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        ...(chrome ? { launchOptions: { executablePath: chrome } } : {}),
      },
    },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: [
    {
      command: `npm run build:admin && npm run preview -w @tux/admin -- --host 127.0.0.1 --port ${base}`,
      url: origin(0),
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: `npm run build -w @tux/operations -- --mode e2e-browser-fallback && cd apps/operations && ../../node_modules/.bin/vite preview --host 127.0.0.1 --port ${base + 1}`,
      url: origin(1),
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: `npm run build:menu && npm run preview -w @tux/menu -- --host 127.0.0.1 --port ${base + 2}`,
      url: origin(2),
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        VITE_CATALOG_PUBLIC_URL: 'https://catalog.test/functions/v1/catalog-public',
        VITE_ORDER_INTAKE_URL: 'https://orders.test/functions/v1/order-intake',
        VITE_TUX_SHOP_ID: '11111111-1111-4111-8111-111111111111',
      },
    },
  ],
});
