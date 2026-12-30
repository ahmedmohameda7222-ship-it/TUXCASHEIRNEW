import { defineConfig } from '@playwright/test';

const menuLayoutTouchSpec = /menu-layout-editor\.touch\.e2e\.ts/;
const menuSuiteSpec = /(?:^|[\\/])(?:menu|menu-account)[\\/]/;
const branchLoginSpec = /operations-branch-login\.e2e\.ts/;
const branchLoginIgnore = process.env['TUX_OPERATIONS_BRANCH_E2E'] === '1' ? [] : [branchLoginSpec];

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.e2e\.ts/,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI']
    ? [['line'], ['html', { outputFolder: 'playwright-report', open: 'never' }]]
    : 'line',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH']
      ? { launchOptions: { executablePath: process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'] } }
      : {}),
  },
  projects: [
    {
      name: 'desktop-browser-fallback',
      testIgnore: [menuLayoutTouchSpec, menuSuiteSpec, ...branchLoginIgnore],
      use: { browserName: 'chromium', viewport: { width: 1440, height: 960 } },
    },
    {
      name: 'mobile-tablet-browser-fallback',
      testIgnore: [menuLayoutTouchSpec, menuSuiteSpec, ...branchLoginIgnore],
      use: { browserName: 'chromium', viewport: { width: 768, height: 1024 } },
    },
    {
      name: 'mobile-browser-fallback',
      testIgnore: [menuLayoutTouchSpec, menuSuiteSpec, ...branchLoginIgnore],
      use: { browserName: 'chromium', viewport: { width: 375, height: 812 } },
    },
    {
      name: 'touch-mobile-browser-fallback',
      testMatch: menuLayoutTouchSpec,
      testIgnore: [menuSuiteSpec, ...branchLoginIgnore],
      use: {
        browserName: 'chromium',
        viewport: { width: 375, height: 812 },
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command:
      process.env['TUX_OPERATIONS_BRANCH_E2E'] === '1'
        ? 'npm run build -w @tux/operations -- --mode e2e-operations && node e2e/whatsappFakeServer.mjs'
        : 'npm run e2e:serve',
    url: 'http://127.0.0.1:4173',
    timeout: 120_000,
    reuseExistingServer: !process.env['CI'],
    env: { TUX_E2E_BROWSER_FALLBACK: '1', VITE_GEOAPIFY_API_KEY: 'fixture-geoapify' },
  },
});
