import { defineConfig } from '@playwright/test';

/**
 * E2E tests expect Postgres + Redis running (docker compose up -d postgres redis minio)
 * and start the API and web app themselves.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  use: { baseURL: 'http://localhost:3000', trace: 'off' },
  webServer: [
    {
      command: 'pnpm --filter @clickthrough/api dev',
      url: 'http://localhost:4000/healthz',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @clickthrough/api dev:worker',
      url: 'http://localhost:4001/',
      reuseExistingServer: true,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @clickthrough/web dev',
      url: 'http://localhost:3000',
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});
