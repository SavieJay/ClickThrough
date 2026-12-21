import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signUp, uploadSample } from './helpers';

/** Builds a video with one graded question at 2s and publishes it; returns the share URL. */
async function publishQuizVideo(page: Page): Promise<string> {
  await signUp(page, 'player');
  const card = await uploadSample(page);
  await card.click();
  await page.getByRole('link', { name: 'Edit interactions' }).click();
  await expect(page.getByText('All changes saved')).toBeVisible();

  await page.getByRole('button', { name: 'Multiple choice' }).click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByLabel('Question').fill('Which colour is the sky?');
  await inspector.getByLabel('Option 1 label').fill('Blue');
  await inspector.getByLabel('Option 2 label').fill('Green');
  await inspector.getByLabel('Mark option 1 correct').check();
  await inspector.getByRole('tab', { name: 'General' }).click();
  await inspector.getByLabel('Start (s)').fill('2');
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Publish' }).click();
  const share = page.getByRole('dialog', { name: 'Publish & share' });
  await share.getByRole('button', { name: 'Publish' }).click();
  const link = share.getByRole('textbox', { name: 'Share link' });
  await expect(link).toHaveValue(/\/v\/[A-Za-z0-9_-]+$/);
  return link.inputValue();
}

test('anonymous viewer watches, answers and completes; embed bridge works', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const shareUrl = await publishQuizVideo(page);
  const publicId = shareUrl.split('/').pop()!;

  // A fresh, cookie-less context: the viewer is anonymous.
  const viewer = await browser.newContext();
  const v = await viewer.newPage();
  const events: number[] = [];
  v.on('response', (r) => {
    if (r.url().endsWith('/v1/events') && r.request().method() === 'POST') events.push(r.status());
  });
  await v.goto(`/v/${publicId}`);
  const player = v.getByRole('region', { name: /Interactive video/ });
  await expect(player).toBeVisible();

  const a11y = await new AxeBuilder({ page: v }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(a11y.violations).toEqual([]);

  await player.getByRole('button', { name: 'Play' }).first().click();

  // The question pauses playback at 2s; the answer is graded on the server.
  const question = v.getByRole('dialog', { name: 'Which colour is the sky?' });
  await expect(question).toBeVisible({ timeout: 20_000 });
  const graded = v.waitForResponse((r) => /\/responses$/.test(r.url()) && r.status() === 200);
  await question.getByLabel('Blue').check();
  await question.getByRole('button', { name: 'Submit' }).click();
  const result = (await (await graded).json()) as { isCorrect: boolean; score: number };
  expect(result.isCorrect).toBe(true);
  await expect(question.getByText('Correct!')).toBeVisible();

  const a11yQuestion = await new AxeBuilder({ page: v }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(a11yQuestion.violations).toEqual([]);

  await question.getByRole('button', { name: 'Continue' }).click();
  await expect(v.getByRole('dialog', { name: 'Thanks for watching' })).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(() => events.filter((s) => s === 202).length).toBeGreaterThan(0);
  await viewer.close();

  // Script embed on a third-party page: iframe injection plus the postMessage bridge.
  // Chrome blocks public pages from reaching loopback unless local-network access is granted.
  const host = await browser.newContext({
    permissions: ['local-network-access'],
    ignoreHTTPSErrors: true,
  });
  const app = new URL(page.url()).origin;
  const hp = await host.newPage();
  // A different origin than the app (127.0.0.1:3000 is never the app's origin here).
  await hp.route('http://127.0.0.1:3000/customer-page', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><title>Host</title><body>
        <div data-clickthrough-id="${publicId}" style="width:640px;height:360px"></div>
        <script src="${app}/embed.js"></script></body></html>`,
    }),
  );
  await hp.goto('http://127.0.0.1:3000/customer-page');
  await hp.waitForFunction(() => 'ClickThrough' in window);
  await hp.evaluate(
    (id) =>
      new Promise<void>((resolve) => {
        const w = window as unknown as {
          ClickThrough: { get(id: string): { on(e: string, f: () => void): void } | undefined };
        };
        w.ClickThrough.get(id)!.on('ready', () => resolve());
      }),
    publicId,
  );
  await expect(
    hp.frameLocator('iframe').getByRole('region', { name: /Interactive video/ }),
  ).toBeVisible();
  await host.close();
});
