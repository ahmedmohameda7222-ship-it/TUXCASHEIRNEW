import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  testMatch: /performance-menu-audit\.spec\.ts/,
  timeout: 90_000,
  workers: 1,
  reporter: 'line',
  use: {
    browserName: 'chromium',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run build:menu && npm run preview -w @tux/menu -- --host 127.0.0.1 --port 4188',
    url: 'http://127.0.0.1:4188',
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      ...process.env,
      VITE_MENU_CUSTOMER_AUTH_ENABLED: 'false',
      VITE_MENU_GOOGLE_AUTH_ENABLED: 'false',
      VITE_CATALOG_PUBLIC_URL: 'http://127.0.0.1:4189/catalog-public',
      VITE_ORDER_INTAKE_URL: 'https://orders.test/functions/v1/order-intake',
      VITE_TUX_SHOP_ID: '11111111-1111-4111-8111-111111111111',
    },
  },
  projects: [{ name: 'performance', use: { baseURL: 'http://127.0.0.1:4188' } }],
});
