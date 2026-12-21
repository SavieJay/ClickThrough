import { defineConfig } from '@playwright/test';

/**
 * E2E tests expect Postgres + Redis running (docker compose up -d) and start the API, worker and
 * web app themselves. Set E2E_BASE_URL to run against an already deployed stack instead (for
 * example https://app.example.com); certificate errors are then ignored for local CAs.
 */
const deployed = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  use: {
    baseURL: deployed ?? 'http://localhost:3000',
    trace: 'off',
    ignoreHTTPSErrors: !!deployed,
  },
  webServer: deployed
    ? []
    : [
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
