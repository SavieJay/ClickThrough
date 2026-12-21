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

test('plans, trial and enterprise security settings', async ({ page, request }) => {
  test.setTimeout(120_000);
  // Billing and SSO are off by default (D57). Run with BILLING_ENABLED=true SSO_ENABLED=true.
  const flags = await (await request.get(`${API}/v1/meta/features`)).json();
  test.skip(!flags.billing || !flags.sso, 'needs BILLING_ENABLED and SSO_ENABLED on the API');
  const email = await signUp(page, 'ent');
  const wsId = sql(
    `SELECT m."workspaceId" FROM "Membership" m JOIN "User" u ON u.id = m."userId" WHERE u.email = '${email}'`,
  );
  const domain = `${wsId.toLowerCase()}.example.test`;

  // ── Billing: new workspaces trial Pro; without Stripe keys plan changes apply at once.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Plan & billing' }).click();
  await expect(page.getByRole('heading', { name: 'Pro plan' })).toBeVisible();
  await expect(page.getByText('Trial: 14 days left')).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Videos' })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: 'Choose Core' }).click();
  await expect(page.getByRole('heading', { name: 'Core plan' })).toBeVisible();
  await expect(page.getByText('Current plan')).toBeVisible();

  // ── Security settings are Enterprise features.
  await page.getByRole('link', { name: 'Security' }).click();
  await expect(page.getByText('Single sign-on is available on the Enterprise plan.')).toBeVisible();
  expect(await axe(page)).toEqual([]);
  sql(`UPDATE "Subscription" SET "planId" = 'enterprise' WHERE "workspaceId" = '${wsId}'`);
  await page.reload();

  // Domains: verification needs a real TXT record, so we mark it verified directly.
  const domains = page.getByRole('region', { name: 'Verified domains' });
  await domains.getByLabel('Domain').fill(domain);
  await domains.getByRole('button', { name: 'Add domain' }).click();
  await expect(domains.getByText('Pending')).toBeVisible();
  await expect(domains.getByText(`_clickthrough.${domain}`)).toBeVisible();
  await domains.getByRole('button', { name: `Verify ${domain}` }).click();
  await expect(domains.getByRole('alert')).toContainText('could not find the TXT record');
  const sso = page.getByRole('region', { name: 'Single sign-on' });
  await expect(sso.getByRole('checkbox', { name: 'Turn on single sign-on' })).toBeDisabled();
  sql(`UPDATE "VerifiedDomain" SET "verifiedAt" = now() WHERE domain = '${domain}'`);
  await page.reload();
  await expect(domains.getByText('Verified', { exact: true })).toBeVisible();
  await expect(sso.getByRole('checkbox', { name: 'Turn on single sign-on' })).toBeEnabled();
  await expect(sso.getByText('/v1/auth/sso/oidc/callback')).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // SCIM: the token is shown once and works against the SCIM API.
  const scim = page.getByRole('region', { name: 'SCIM provisioning' });
  await scim.getByLabel('Token name').fill('Okta');
  await scim.getByRole('button', { name: 'Create token' }).click();
  const token = (await scim.getByRole('status').locator('code').textContent())!.trim();
  expect(token).toMatch(/^ctscim_/);
  const users = await page.request.get(`${API}/scim/v2/Users`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(users.status()).toBe(200);
  expect((await users.json()).totalResults).toBe(1);
  await expect(scim.getByRole('cell', { name: 'Okta', exact: true })).toBeVisible();

  // IP allowlist: refuses a list that would lock you out.
  const ip = page.getByRole('region', { name: 'IP allowlist' });
  await ip.getByLabel('Addresses and ranges, one per line').fill('203.0.113.0/24');
  await ip.getByRole('button', { name: 'Save allowlist' }).click();
  await expect(ip.getByRole('alert')).toContainText('must be in the list');
  const yourIp = (await ip.locator('#ip-help code').textContent())!.trim();
  await ip.getByLabel('Addresses and ranges, one per line').fill(`203.0.113.0/24\n${yourIp}`);
  await ip.getByRole('button', { name: 'Save allowlist' }).click();
  await expect(ip.getByRole('status')).toHaveText('Saved');
  await expect(ip.getByText('2 entries active.')).toBeVisible();
  await ip.getByLabel('Addresses and ranges, one per line').fill('');
  await ip.getByRole('button', { name: 'Save allowlist' }).click();
  await expect(ip.getByText('Not active.')).toBeVisible();

  // Custom domain: shows the CNAME and TXT records to add.
  const cd = page.getByRole('region', { name: 'Custom player domain' });
  await cd.getByLabel('Subdomain').fill(`videos.${domain}`);
  await cd.getByRole('button', { name: 'Set domain' }).click();
  await expect(cd.getByText('CNAME')).toBeVisible();
  await expect(cd.getByText(`_clickthrough.videos.${domain}`)).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // ── Login: SSO discovery by email domain.
  await page.context().clearCookies();
  await page.goto('/login?error=sso_required');
  await expect(
    page.getByRole('alert').filter({ hasText: 'requires single sign-on' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with SSO' }).click();
  await page.getByLabel('Work email').fill('someone@unknown-domain.test');
  await page.getByRole('button', { name: 'Continue with SSO' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'not set up for this email domain' }),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);
});
