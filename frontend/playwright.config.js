import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests: real Chromium against the real backend (MongoDB + Redis) through the Vite dev
 * server, which proxies /api and /socket.io exactly like nginx does in production.
 *
 *   npm run test:e2e            (starts backend + Vite if they are not already running)
 *
 * The backend reads its settings from backend/.env locally; CI passes them as env vars.
 * Global setup re-seeds the demo data, so tests always start from the same board.
 */
const BACKEND_URL = process.env.E2E_BACKEND_URL || 'http://localhost:5000';
const APP_URL = process.env.E2E_APP_URL || 'http://localhost:5173';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.js',
  fullyParallel: false,
  workers: 1, // tests share the seeded board
  timeout: 45_000,
  expect: { timeout: 8_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: APP_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      command: 'node server.js',
      cwd: '../backend',
      url: `${BACKEND_URL}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      stdout: 'ignore',
    },
    {
      command: 'npx vite --port 5173 --strictPort',
      url: APP_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
