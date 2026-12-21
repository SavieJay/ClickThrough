import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signUp, uploadSample } from './helpers';

const axe = (page: Page) =>
  new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze()
    .then((r) => r.violations);

/**
 * The whole loop from the brief: sign up, upload, add a question that branches, publish,
 * watch as an anonymous viewer and answer, then find that viewer's session in the reports
 * and download the CSV.
 */
test('author → anonymous viewer → per-viewer report and CSV', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await signUp(page, 'report');
  const card = await uploadSample(page);
  await card.click();
  await page.waitForURL(/\/app\/videos\/[^/]+$/);
  const videoUrl = page.url();
  await page.getByRole('link', { name: 'Edit interactions' }).click();
  await expect(page.getByText('All changes saved')).toBeVisible();

  // A graded question at 2s whose correct answer branches to a second scene.
  await page.getByRole('button', { name: 'Multiple choice' }).click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByLabel('Question').fill('Where should we go next?');
  await inspector.getByLabel('Option 1 label').fill('The lighthouse');
  await inspector.getByLabel('Option 2 label').fill('The harbour');
  await inspector.getByLabel('Mark option 1 correct').check();
  await page.getByRole('tab', { name: 'Branching' }).click();
  await page.getByRole('button', { name: 'Scene from playhead' }).click();
  await page.getByRole('button', { name: 'Scene from playhead' }).click();
  await page.getByLabel('Scene 1 end (seconds)').fill('6');
  await page.getByLabel('Scene 2 start (seconds)').fill('6');
  await page.getByLabel('Scene 2 end (seconds)').fill('12');
  await page.getByLabel('Scene name').nth(1).fill('Lighthouse');
  await inspector.getByRole('tab', { name: 'General' }).click();
  await inspector.getByLabel('Start (s)').fill('2');
  await inspector.getByLabel('Scene').selectOption({ label: 'Scene 1' });
  await inspector.getByRole('tab', { name: 'Content' }).click();
  await inspector.getByLabel('Branch to').first().selectOption({ label: 'Lighthouse' });
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Publish' }).click();
  const share = page.getByRole('dialog', { name: 'Publish & share' });
  await share.getByRole('button', { name: 'Publish' }).click();
  const link = share.getByRole('textbox', { name: 'Share link' });
  await expect(link).toHaveValue(/\/v\/[A-Za-z0-9_-]+$/);
  const publicId = (await link.inputValue()).split('/').pop()!;

  // The published video can be exported as an LMS package.
  const lms = share.getByRole('group', { name: 'LMS package' });
  await lms.getByLabel('Standard').selectOption('scorm2004');
  await lms.getByLabel('Complete when').selectOption('passed');
  await lms.getByLabel('Passing score (%)').fill('75');
  const pkg = page.waitForEvent('download');
  await lms.getByRole('button', { name: 'Download' }).click();
  const zip = await pkg;
  expect(zip.suggestedFilename()).toMatch(/-scorm2004\.zip$/);
  const bytes = await readFile((await zip.path())!);
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  expect(await axe(page)).toEqual([]);

  // Anonymous viewer in a fresh, cookie-less context.
  const ctx = await browser.newContext();
  const v = await ctx.newPage();
  await v.goto(`/v/${publicId}`);
  const player = v.getByRole('region', { name: /Interactive video/ });
  await player.getByRole('button', { name: 'Play' }).first().click();
  const question = v.getByRole('dialog', { name: 'Where should we go next?' });
  await expect(question).toBeVisible({ timeout: 20_000 });
  await question.getByLabel('The lighthouse').check();
  await question.getByRole('button', { name: 'Submit' }).click();
  await question.getByRole('button', { name: 'Continue' }).click();
  await expect(v.getByRole('dialog', { name: 'Thanks for watching' })).toBeVisible({
    timeout: 30_000,
  });
  await ctx.close();

  // Video analytics: the view, the answer distribution and the path are there once the
  // event queue has been drained by the worker.
  await page.goto(`${videoUrl}/analytics`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('term').filter({ hasText: 'Views' }).locator('+ dd')).toHaveText(
      '1',
      {
        timeout: 2_000,
      },
    );
    await expect(page.getByText('Completed', { exact: true })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  const answers = page.getByRole('list', { name: 'Answers to Where should we go next?' });
  await expect(answers.getByText('100% · 1')).toBeVisible();
  await expect(page.getByRole('cell', { name: /Lighthouse/ })).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // CSV: one row for the session with the answer and its correctness.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Responses CSV' }).click();
  const csv = (await readFile((await (await download).path())!, 'utf8')).replace(/^\uFEFF/, '');
  const [head, row, extra] = csv.trim().split(/\r?\n/);
  expect(head).toContain('Where should we go next?,Where should we go next? (correct)');
  expect(row).toContain('The lighthouse,true');
  expect(row).toMatch(/,true,/); // completed
  expect(extra).toBeUndefined();

  // The anonymous viewer's own report: answer, result, path and timeline.
  await page.getByRole('link', { name: /\d{4}/ }).first().click();
  await expect(page.getByRole('heading', { name: /Anonymous viewer/ })).toBeVisible();
  // One correct answer to the only graded question: 100%. The viewer played 0–2s and 6–12s.
  const kpi = (label: string) => page.getByRole('term').filter({ hasText: label }).locator('+ dd');
  await expect(kpi('Score')).toHaveText('100%');
  const watched = Number((await kpi('Watched').innerText()).replace(/s$/, ''));
  expect(watched).toBeGreaterThanOrEqual(7);
  expect(watched).toBeLessThanOrEqual(9);
  await expect(page.getByRole('cell', { name: 'The lighthouse' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Correct' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Lighthouse' }).first()).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Session timeline' }).getByText('Completed'),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);

  // Workspace dashboard and sessions list.
  await page.getByRole('link', { name: 'Reports', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'e2e-sample' })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole('link', { name: 'Sessions', exact: true }).click();
  await expect(page.getByText('Anonymous')).toBeVisible();
  expect(await axe(page)).toEqual([]);
});
