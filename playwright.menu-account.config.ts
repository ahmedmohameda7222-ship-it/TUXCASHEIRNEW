import { defineConfig } from '@playwright/test';

// Fixture-only browser contract using the actual Menu bundle and Auth SDK.
// No external requests or real users/orders. Real GoTrue/Mailpit acceptance
// remains a separate requirement documented in CUSTOMER-ACCOUNTS.md.
export default defineConfig({
  testDir: './e2e/menu-account',
  outputDir: 'test-results/menu-account',
  testMatch: /.*\.e2e\.ts/,
  timeout: 60000,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:4179',
    browserName: 'chromium',
    viewport: { width: 390, height: 844 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH']
      ? { launchOptions: { executablePath: process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'] } }
      : {}),
  },
  webServer: {
    command: 'npm run build:menu && npm run preview -w @tux/menu -- --host 127.0.0.1 --port 4179',
    url: 'http://127.0.0.1:4179',
    timeout: 120000,
    reuseExistingServer: false,
    env: {
      ...process.env,
      VITE_MENU_CUSTOMER_AUTH_ENABLED: 'true',
      VITE_MENU_CUSTOMER_DELETE_ENABLED: 'true',
      VITE_MENU_GOOGLE_AUTH_ENABLED: 'true',
      VITE_MENU_GOOGLE_AUTH_ORIGIN: 'http://127.0.0.1:4179',
      VITE_MENU_PUBLIC_DELIVERY_ENABLED: 'true',
      VITE_MENU_REVERSE_GEOCODE_URL: 'https://geocode.test/reverse',
      VITE_MENU_GEOAPIFY_API_KEY:
        process.env['TEST_GEOAPIFY_BROWSER'] === '1' ? 'fixture-geoapify' : '',
      VITE_TUX_MAP_TILE_URL: 'https://tiles.test/{z}/{x}/{y}.png',
      VITE_TUX_MAP_ATTRIBUTION: 'Fixture maps',
      VITE_SUPABASE_URL: 'https://customer-auth.test',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
      VITE_CATALOG_PUBLIC_URL: 'https://catalog.test/functions/v1/catalog-public',
      VITE_ORDER_INTAKE_URL: 'https://orders.test/functions/v1/order-intake',
      VITE_TUX_SHOP_ID: '11111111-1111-4111-8111-111111111111',
    },
  },
});
