import { defineConfig } from 'vitest/config';

// Tests use their own database so they never touch dev data. The app role (not a superuser)
// is used for queries, so row-level security is exercised exactly as in production.
const testDbUrl =
  process.env.TEST_DATABASE_URL ??
  'postgres://docchat_app:docchat_local_app@localhost:5433/docchat_test';
const testAdminUrl =
  process.env.TEST_DATABASE_ADMIN_URL ??
  'postgres://docchat_admin:docchat_local_admin@localhost:5433/docchat_test';

const testEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  DATABASE_ADMIN_URL: testAdminUrl,
  STORAGE_DRIVER: 'local',
  STORAGE_LOCAL_DIR: './data/test-uploads',
  WEB_ORIGIN: 'http://localhost:3000',
  OPENAI_API_KEY: '',
};
Object.assign(process.env, testEnv);

export default defineConfig({
  test: {
    env: testEnv,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['src/**/*.test.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/**/*.test.ts'],
          globalSetup: ['test/global-setup.ts'],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
