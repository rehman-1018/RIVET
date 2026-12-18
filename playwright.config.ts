import { defineConfig } from '@playwright/test';
// Needs the stack from .env.local (real Supabase project OR `npm run stack:up`), a production build, and demo data (`npm run demo:setup`; done by global-setup).
// Developers: `npx playwright install chromium`. This sandbox: PW_CHROMIUM_PATH points at a bundled Chromium binary.
const exe = process.env.PW_CHROMIUM_PATH;
export default defineConfig({
  testDir: 'tests/e2e', fullyParallel: false, workers: 1, retries: 0, timeout: 45_000, expect: { timeout: 10_000 },
  reporter: [['list']], outputDir: 'test-results',
  globalSetup: './tests/e2e/global-setup.ts', globalTeardown: './tests/e2e/global-teardown.ts',
  use: { baseURL: 'http://127.0.0.1:3100', screenshot: 'only-on-failure', trace: 'off',
    launchOptions: { executablePath: exe, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] } },
  webServer: { stdout: process.env.PW_SERVER_LOG ? 'pipe' : 'ignore', stderr: 'pipe', command: 'node node_modules/next/dist/bin/next start -p 3100', url: 'http://127.0.0.1:3100/login', reuseExistingServer: true, timeout: 60_000 },
});
