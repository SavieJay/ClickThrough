import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signUp, uploadSample } from './helpers';

const TRANSCRIPT =
  'Welcome to the ladder safety lesson. Always place the ladder on firm, level ground. ' +
  'Keep three points of contact while climbing, two hands and one foot or two feet and one hand. ' +
  'Never stand on the top two rungs. Store ladders flat in a dry place when the job is done.';

test('Genie: transcript, questions and viewer Q&A (offline provider)', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await signUp(page, 'genie');
  const card = await uploadSample(page);
  await card.click();
  await page.getByRole('link', { name: 'Edit interactions' }).click();
  await expect(page.getByText('All changes saved')).toBeVisible();

  await page.getByRole('tab', { name: 'Genie' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Genie' });
  await expect(panel.getByText(/Offline mode/)).toBeVisible();
  await panel.getByLabel('Paste a transcript').fill(TRANSCRIPT);
  await panel.getByRole('button', { name: 'Save transcript' }).click();
  await expect(panel.getByText(/passages indexed/)).toBeVisible();

  // Ask with timestamp citations.
  await panel
    .getByLabel('Question', { exact: true })
    .fill('How many points of contact while climbing?');
  await panel.getByRole('button', { name: 'Ask Genie' }).click();
  await expect(panel.getByText(/three points of contact/).first()).toBeVisible();

  // Suggested questions become real elements.
  await panel.getByRole('button', { name: 'Suggest questions' }).click();
  const suggestions = panel.getByRole('list', { name: 'Suggested questions' });
  await expect(suggestions).toBeVisible();
  await suggestions.getByRole('button', { name: 'Add all' }).click();
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });

  // Let viewers ask questions.
  await panel.getByLabel('Let viewers ask Genie about this video').check();
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });

  const a11y = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .exclude('.react-flow')
    .analyze();
  expect(a11y.violations).toEqual([]);

  await page.getByRole('button', { name: 'Publish' }).click();
  const share = page.getByRole('dialog', { name: 'Publish & share' });
  await share.getByRole('button', { name: 'Publish' }).click();
  const link = share.getByRole('textbox', { name: 'Share link' });
  await expect(link).toHaveValue(/\/v\/[A-Za-z0-9_-]+$/);
  const publicId = (await link.inputValue()).split('/').pop()!;

  const viewer = await browser.newContext();
  const v = await viewer.newPage();
  await v.goto(`/v/${publicId}`);
  const player = v.getByRole('region', { name: /Interactive video/ });
  await player.getByRole('button', { name: 'Ask about this video' }).click();
  const ask = player.getByRole('complementary', { name: 'Ask about this video' });
  await ask.getByLabel('Type a question').fill('Where should I store ladders?');
  await ask.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(ask.getByText(/Store ladders flat in a dry place/)).toBeVisible();
  await expect(ask.getByRole('button', { name: /Jump to/ }).first()).toBeVisible();
  const a11yPlayer = await new AxeBuilder({ page: v }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(a11yPlayer.violations).toEqual([]);
  await viewer.close();
});
