import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  testMatch: 'managed-operations.stage.ts',
  timeout: 60000,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:4177',
    browserName: 'chromium',
    headless: true,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
  ],
  webServer: {
    command:
      'npm run dev -w @tux/operations -- --mode e2e-multidevice-stage --host 127.0.0.1 --port 4177 --strictPort',
    url: 'http://127.0.0.1:4177',
    timeout: 120000,
    reuseExistingServer: false,
  },
});
