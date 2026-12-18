import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signUp, uploadSample } from './helpers';

test('build an interactive video: question, scenes, branch, settings', async ({ page }) => {
  test.setTimeout(150_000);
  await signUp(page, 'editor');
  const card = await uploadSample(page);
  await card.click();
  await page.getByRole('link', { name: 'Edit interactions' }).click();
  await expect(page.getByText('All changes saved')).toBeVisible();

  // Add a multiple-choice question at the playhead and edit it.
  await page.getByRole('button', { name: 'Multiple choice' }).click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByLabel('Question').fill('Which path do you choose?');
  await inspector.getByLabel('Option 1 label').fill('Left');
  await inspector.getByLabel('Option 2 label').fill('Right');
  await inspector.getByLabel('Mark option 1 correct').check();
  await expect(page.getByTestId('stage').getByText('Which path do you choose?')).toBeVisible();
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });

  // Two scenes; first is the start, the question lives in it and branches to the second.
  await page.getByRole('tab', { name: 'Branching' }).click();
  await page.getByRole('button', { name: 'Scene from playhead' }).click();
  await page.getByRole('button', { name: 'Scene from playhead' }).click();
  await page.getByLabel('Scene 1 end (seconds)').fill('6');
  await page.getByLabel('Scene 2 start (seconds)').fill('6');
  await page.getByLabel('Scene 2 end (seconds)').fill('12');
  await expect(page.getByTestId('branch-graph').getByText('Scene 2')).toBeVisible();

  await inspector.getByRole('tab', { name: 'General' }).click();
  await inspector.getByLabel('Scene').selectOption({ label: 'Scene 1' });
  await inspector.getByRole('tab', { name: 'Content' }).click();
  await inspector.getByLabel('Branch to').first().selectOption({ label: 'Scene 2' });
  await expect(page.getByTestId('branch-graph').getByText('Left')).toBeVisible();

  // Undo / redo round-trips the last change.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('branch-graph').getByText('Left')).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(page.getByTestId('branch-graph').getByText('Left')).toBeVisible();

  // Video settings.
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByLabel('Passing score (%)').fill('70');
  await page.getByLabel('Prevent skipping ahead').check();
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });

  const a11y = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .exclude('.react-flow') // third-party graph canvas; covered by the scene list alternative
    .analyze();
  expect(a11y.violations).toEqual([]);

  // Everything persisted.
  await page.reload();
  await expect(page.getByText('All changes saved')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Multiple choice element|Which path/ }).first(),
  ).toBeAttached();
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByLabel('Passing score (%)')).toHaveValue('70');
  await page.getByRole('tab', { name: 'Branching' }).click();
  await expect(page.getByTestId('branch-graph').getByText('Left')).toBeVisible();
  await expect(page.getByText('No branching problems found.')).toBeVisible();

  // Preview plays the draft with the real player.
  await page.getByRole('button', { name: 'Preview' }).click();
  const preview = page.getByRole('dialog', { name: 'Preview' });
  await expect(preview.getByRole('region', { name: /Interactive video/ })).toBeVisible();
  await preview.getByRole('button', { name: 'Close' }).first().click();

  // Publish.
  await page.getByRole('button', { name: 'Publish' }).click();
  const share = page.getByRole('dialog', { name: 'Publish & share' });
  await share.getByRole('button', { name: 'Publish' }).click();
  await expect(share.getByText('Published', { exact: true })).toBeVisible();
  await expect(share.getByRole('textbox', { name: 'Share link' })).toHaveValue(
    /\/v\/[A-Za-z0-9_-]+$/,
  );
});
