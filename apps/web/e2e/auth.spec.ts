import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('sign up, land in the dashboard, invite a teammate, sign out', async ({ page }) => {
  const email = `e2e-${Date.now()}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Your name').fill('E2E Tester');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password (10+ characters)').fill('correct-horse-battery');
  await page.getByLabel('Workspace name (optional)').fill('E2E Workspace');
  await page.getByRole('button', { name: /^(Start free trial|Create account)$/ }).click();

  await expect(page.getByRole('heading', { name: 'Videos' })).toBeVisible();
  await expect(page.getByLabel('Workspace')).toHaveValue(/.+/);

  await page.getByRole('link', { name: 'Team' }).click();
  await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible();
  await page.getByLabel('Email').fill(`invitee-${Date.now()}@example.com`);
  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByRole('button', { name: 'Revoke' })).toBeVisible();

  const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(a11y.violations).toEqual([]);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
});

test('login page is accessible and rejects bad credentials', async ({ page }) => {
  await page.goto('/login');
  const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(a11y.violations).toEqual([]);
  await page.getByLabel('Email').fill('nobody@example.com');
  await page.getByLabel('Password').fill('wrong-password-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Invalid' })).toHaveText(
    'Invalid email or password',
  );
});
