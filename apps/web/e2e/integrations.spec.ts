import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signUp } from './helpers';

const axe = (page: Page) =>
  new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze()
    .then((r) => r.violations);

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const DB = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/clickthrough';
const sql = (q: string) => execFileSync('psql', [DB, '-tAc', q], { encoding: 'utf8' }).trim();

test('developer settings: API keys, webhooks with delivery log, integrations', async ({ page }) => {
  test.setTimeout(120_000);
  const email = await signUp(page, 'dev');
  await page.getByRole('link', { name: 'Integrations' }).click();
  await expect(page.getByRole('heading', { name: 'Integrations', level: 1 })).toBeVisible();

  // ── Integrations: HubSpot validates the token before saving; scaffolds are labelled.
  const hubspot = page.getByRole('region', { name: 'HubSpot' });
  await expect(hubspot.getByText('Not connected')).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Coming soon' }).getByText('Salesforce'),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await hubspot.getByLabel('Private app access token').fill('pat-na1-not-a-real-token');
  await hubspot.getByRole('button', { name: 'Connect HubSpot' }).click();
  await expect(hubspot.getByRole('alert')).toContainText(/HubSpot/);
  await expect(hubspot.getByText('Not connected')).toBeVisible();

  // ── API keys: shown once, then usable as a bearer token.
  await page.getByRole('link', { name: 'API keys' }).click();
  await page.getByLabel('Name').fill('Zapier');
  await page.getByRole('checkbox', { name: /^webhooks:write/ }).check();
  await page.getByRole('button', { name: 'Create key' }).click();
  const keyField = page.getByRole('textbox', { name: 'Your new API key' });
  const key = await keyField.inputValue();
  expect(key).toMatch(/^ctk_/);
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(keyField).toBeHidden();
  await expect(page.getByRole('cell', { name: 'Zapier', exact: true })).toBeVisible();
  const me = await page.request.get(`${API}/v1/api-key`, {
    headers: { authorization: `Bearer ${key}` },
  });
  expect(me.status()).toBe(200);
  expect((await me.json()).scopes).toContain('webhooks:write');

  // ── Webhooks: private targets are refused (SSRF), with a readable error.
  await page.getByRole('link', { name: 'Webhooks' }).click();
  await page.getByLabel('Endpoint URL').fill('http://127.0.0.1/hook');
  await page.getByRole('button', { name: 'Add endpoint' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: /address is not allowed/i }),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // This sandbox has no outbound DNS, so seed an endpoint with a past delivery directly.
  const ws = sql(
    `select m."workspaceId" from "Membership" m join "User" u on u.id = m."userId" where u.email = '${email}'`,
  );
  const hookId = `e2ehook${Date.now()}`;
  sql(
    `insert into "Webhook" (id, "workspaceId", url, events, "secretEnc", "updatedAt") values ('${hookId}', '${ws}', 'https://hooks.example.com/e2e', '{session.completed}', 'placeholder', now());
     insert into "WebhookDelivery" (id, "workspaceId", "webhookId", event, "eventId", payload, status, attempts, "responseCode", "responseBody", "durationMs", "updatedAt")
     values ('${hookId}d1', '${ws}', '${hookId}', 'session.completed', 'evt_e2e1', '{"id":"evt_e2e1","type":"session.completed","data":{"session":{"id":"s1"}}}', 'success', 1, 200, 'ok', 42, now())`,
  );
  await page.reload();
  await page.getByRole('link', { name: 'https://hooks.example.com/e2e' }).click();
  await expect(page.getByRole('heading', { name: 'https://hooks.example.com/e2e' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Delivered' })).toBeVisible();

  // Rotating issues a new secret (shown once); replays and tests then sign with it.
  await page.getByRole('button', { name: 'Rotate secret' }).click();
  await expect(page.getByRole('textbox', { name: 'New signing secret' })).toHaveValue(/^whsec_/);
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: /^Replay delivery from/ }).click();
  await expect(page.getByText('Replay queued.')).toBeVisible();
  await expect(page.getByText('(replay)')).toBeVisible();

  // Delivery details show the payload.
  await page.getByRole('row').nth(2).getByRole('button').first().click();
  const details = page.getByRole('region', { name: 'Delivery details' });
  await expect(details.getByText('"evt_e2e1"')).toBeVisible();
  expect(await axe(page)).toEqual([]);

  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Turn on' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.waitForURL(/\/app\/integrations\/webhooks$/);
  await expect(page.getByText('No webhooks yet.')).toBeVisible();
});
