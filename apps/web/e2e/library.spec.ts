import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { sampleVideo, signUp } from './helpers';

test('upload a video, watch it process, and organise the library', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, 'lib');

  await page.getByRole('button', { name: 'Upload' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload videos' });
  await dialog.locator('input[type=file]').setInputFiles(sampleVideo());
  await expect(dialog.getByText('Uploaded — processing')).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();

  const card = page.getByRole('link', { name: /e2e-sample/ });
  await expect(card).toBeVisible();
  await expect(card.getByText('Ready')).toBeVisible({ timeout: 60_000 });
  await expect(card.locator('img')).toHaveAttribute('src', /\/media\/.+thumb\.jpg$/);

  const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(a11y.violations).toEqual([]);

  // Tag it via bulk actions, then filter by the tag.
  await page.getByLabel('Select e2e-sample').check();
  page.once('dialog', (d) => void d.accept('launch'));
  await page.getByLabel('Tag selected').selectOption('__new');
  await expect(card.getByText('launch')).toBeVisible();
  await page.getByLabel('Tag', { exact: true }).selectOption({ label: 'launch' });
  await expect(page.getByRole('link', { name: /e2e-sample/ })).toHaveCount(1);

  // Detail page plays HLS.
  await card.click();
  await expect(page.getByRole('heading', { name: 'e2e-sample' })).toBeVisible();
  const video = page.locator('video');
  await expect
    .poll(async () => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 20_000 })
    .toBeGreaterThan(0);
  await expect(page.getByText('320×240')).toBeVisible();
});
