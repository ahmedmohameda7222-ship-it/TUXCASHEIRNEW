import { defineConfig } from '@playwright/test';
const port = process.env.TUX_WORKSPACES_PORT ?? '4324';
export default defineConfig({
  testDir: './e2e',
  testMatch: /operations-workspaces-refinement\.e2e\.ts/,
  timeout: 120_000,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:' + port,
    browserName: 'chromium',
    viewport: { width: 390, height: 844 },
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } }
      : {}),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      'npm run build -w @tux/operations -- --mode e2e-browser-fallback && cd apps/operations && ../../node_modules/.bin/vite preview --host 127.0.0.1 --port ' +
      port,
    url: 'http://127.0.0.1:' + port,
    timeout: 120_000,
    reuseExistingServer: false,
  },
});
