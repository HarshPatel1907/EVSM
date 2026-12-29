import { defineConfig, devices } from '@playwright/test';

// 11:05 am in India, whatever time the tests run. Set once and inherited by the server and every worker.
const IST = 330 * 60_000, DAY = 86_400_000, now = Date.now();
process.env.E2E_OFFSET ??= String(Math.floor((now + IST) / DAY) * DAY - IST + (11 * 60 + 5) * 60_000 - now);
const PORT = 4173;

export default defineConfig({
  testDir: 'e2e', fullyParallel: true, forbidOnly: !!process.env.CI, retries: 0, timeout: 40_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${PORT}`, locale: 'en-IN', permissions: [], contextOptions: { reducedMotion: 'reduce' } },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } }, testMatch: /screens|desktop/ },
  ],
  webServer: { command: `tsx e2e/server.ts`, url: `http://localhost:${PORT}/api/health`, env: { PORT: String(PORT) }, reuseExistingServer: false },
});
