import { defineConfig } from '@playwright/test';
import base from './playwright.menu.config';
export default defineConfig({
  ...base,
  projects: [
    {
      name: 'webkit-mobile-carousel',
      use: {
        browserName: 'webkit',
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
  testMatch: /best-sellers-carousel\.e2e\.ts/,
});
