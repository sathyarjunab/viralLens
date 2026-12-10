import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests drive the real web app, API, worker and Postgres. The model is the offline
 * stand-in (AI_PROVIDER=offline), so runs are deterministic and need no API key.
 *
 * Needs Postgres with pgvector and the app role (`docker compose up db` locally).
 * Override the database with E2E_DATABASE_URL / E2E_DATABASE_ADMIN_URL.
 */
const API_PORT = 4100;
const WEB_PORT = 3100;
const root = path.resolve(__dirname, '../..');
const ci = !!process.env.CI;
/** Point at an already-running deployment (Docker, staging) instead of starting servers. */
const external = process.env.E2E_BASE_URL;

const apiEnv = {
  NODE_ENV: 'development',
  AI_PROVIDER: 'offline',
  API_PORT: String(API_PORT),
  WEB_ORIGIN: `http://localhost:${WEB_PORT}`,
  COOKIE_SECURE: 'false',
  RUN_MIGRATIONS: 'true',
  RUN_WORKER: 'true',
  LOG_LEVEL: 'warn',
  STORAGE_DRIVER: 'local',
  STORAGE_LOCAL_DIR: path.join(root, 'apps/api/data/e2e-uploads'),
  DATABASE_URL:
    process.env.E2E_DATABASE_URL ??
    'postgres://docchat_app:docchat_local_app@localhost:5433/docchat',
  DATABASE_ADMIN_URL:
    process.env.E2E_DATABASE_ADMIN_URL ??
    'postgres://docchat_admin:docchat_local_admin@localhost:5433/docchat',
};

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: ci ? 1 : 0,
  reporter: ci ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: external ?? `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      // PW_CHANNEL=msedge (or chrome) uses an installed browser instead of Playwright's download.
      use: { ...devices['Desktop Chrome'], channel: process.env.PW_CHANNEL || undefined },
    },
  ],
  webServer: external
    ? undefined
    : [
        {
          command: 'pnpm --filter @docchat/api exec tsx src/main.ts',
          cwd: root,
          url: `http://localhost:${API_PORT}/readyz`,
          env: apiEnv,
          reuseExistingServer: !ci,
          timeout: 120_000,
        },
        {
          command: ci
            ? `pnpm --filter @docchat/web exec next start --port ${WEB_PORT}`
            : `pnpm --filter @docchat/web exec next dev --port ${WEB_PORT}`,
          cwd: root,
          url: `http://localhost:${WEB_PORT}`,
          env: { API_INTERNAL_URL: `http://localhost:${API_PORT}` },
          reuseExistingServer: !ci,
          timeout: 180_000,
        },
      ],
});
