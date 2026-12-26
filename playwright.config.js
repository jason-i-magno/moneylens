import { defineConfig, devices } from '@playwright/test';

// `npm run test:browser`. Each test starts its own server with an empty database (browser-tests/fixtures.js).
export default defineConfig({
  testDir: 'browser-tests',
  globalSetup: './browser-tests/globalSetup.js',
  fullyParallel: true,
  workers: '50%', // of the computer's cores
  timeout: 60_000, // opening every page takes a while on a small CI machine
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    // Like the unit tests: well west of UTC, so a date computed in UTC shows up as the wrong day
    timezoneId: 'Etc/GMT+10',
    locale: 'en-US',
    trace: 'retain-on-failure',
  },
});
