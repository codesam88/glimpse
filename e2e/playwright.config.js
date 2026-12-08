import { defineConfig, devices } from 'playwright/test'

const port = process.env.E2E_PORT || 4173

export default defineConfig({
  testDir: './tests',
  timeout: 60000,
  expect: { timeout: 5000 },
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  // vite preview owns the server lifecycle (replaces the old harness.mjs).
  // strictPort: a lost port race fails fast instead of silently moving.
  // Invoke the vite binary directly (not via `npm run`): Playwright kills
  // exactly what it spawned, and an npm/sh wrapper would orphan the server
  // (reparented to init, surviving the run and breaking the next one).
  webServer: {
    command: `./node_modules/.bin/vite preview --port ${port} --host 127.0.0.1 --strictPort`,
    cwd: '../web',
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: !process.env.CI,
  },
})