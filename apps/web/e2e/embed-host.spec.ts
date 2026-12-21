import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { devices, expect, test, type Browser } from '@playwright/test';
import { signUp, uploadSample } from './helpers';

/**
 * The example host page (examples/embed) served from its own origin, as a customer's site
 * would be: iframe embed driven over postMessage, and the script embed with its JS API.
 * Run on desktop and on emulated phones (Chromium with phone viewport, touch and user agent).
 */
let server: Server;
let host = '';
test.beforeAll(async () => {
  const html = readFileSync(path.resolve(__dirname, '../../../examples/embed/index.html'));
  server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html' }).end(html),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function watchOn(
  browser: Browser,
  publicId: string,
  device: (typeof devices)[string] | null,
  app: string,
) {
  const { defaultBrowserType: _ignored, ...opts } = device ?? { defaultBrowserType: 'chromium' };
  const ctx = await browser.newContext({
    ...(device ? opts : { viewport: { width: 1280, height: 900 } }),
    ignoreHTTPSErrors: true,
  });
  const page = await ctx.newPage();
  await page.goto(`${host}/?id=${publicId}&app=${encodeURIComponent(app)}`);
  const iframeLog = page.locator('#iframe-log');
  const scriptLog = page.locator('#script-log');
  await expect(iframeLog).toContainText('ready {"title":"e2e-sample"', { timeout: 20_000 });
  await expect(scriptLog).toContainText('ready', { timeout: 20_000 });

  // Iframe: the host page starts playback over postMessage; the viewer answers inside.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const q = page.frameLocator('#iframe-embed').getByRole('dialog', { name: 'Pick a door' });
  await expect(q).toBeVisible({ timeout: 20_000 });
  const option = q.getByLabel('Door A');
  if (device?.hasTouch) await option.tap();
  else await option.check();
  await q.getByRole('button', { name: 'Submit' }).click();
  await q.getByRole('button', { name: 'Continue' }).click();
  await expect(iframeLog).toContainText('"isCorrect":true');
  await expect(iframeLog).toContainText('branch');
  await expect(iframeLog).toContainText('complete {"score":100}', { timeout: 30_000 });

  // Script embed: the JS API reports playback started inside its iframe.
  await page.locator('#script-embed iframe').scrollIntoViewIfNeeded();
  await page.frameLocator('#script-embed iframe').locator('.ct-big-play').click();
  await expect(scriptLog).toContainText('play');
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await ctx.close();
}

test('embeds on a plain HTML page from another origin, desktop and phones', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await signUp(page, 'embed');
  await (await uploadSample(page)).click();
  await page.getByRole('link', { name: 'Edit interactions' }).click();
  await expect(page.getByText('All changes saved')).toBeVisible();
  await page.getByRole('button', { name: 'Multiple choice' }).click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByLabel('Question').fill('Pick a door');
  await inspector.getByLabel('Option 1 label').fill('Door A');
  await inspector.getByLabel('Option 2 label').fill('Door B');
  await inspector.getByLabel('Mark option 1 correct').check();
  await page.getByRole('tab', { name: 'Branching' }).click();
  await page.getByRole('button', { name: 'Scene from playhead' }).click();
  await page.getByRole('button', { name: 'Scene from playhead' }).click();
  await page.getByLabel('Scene 1 end (seconds)').fill('6');
  await page.getByLabel('Scene 2 start (seconds)').fill('6');
  await page.getByLabel('Scene 2 end (seconds)').fill('12');
  await inspector.getByRole('tab', { name: 'General' }).click();
  await inspector.getByLabel('Start (s)').fill('2');
  await inspector.getByLabel('Scene').selectOption({ label: 'Scene 1' });
  await inspector.getByRole('tab', { name: 'Content' }).click();
  await inspector.getByLabel('Branch to').first().selectOption({ label: 'Scene 2' });
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Publish' }).click();
  const share = page.getByRole('dialog', { name: 'Publish & share' });
  await share.getByRole('button', { name: 'Publish' }).click();
  const link = share.getByRole('textbox', { name: 'Share link' });
  await expect(link).toHaveValue(/\/v\/[A-Za-z0-9_-]+$/);
  const publicId = (await link.inputValue()).split('/').pop()!;

  const app = new URL(page.url()).origin;
  await watchOn(browser, publicId, null, app);
  await watchOn(browser, publicId, devices['Pixel 7'], app);
  await watchOn(browser, publicId, devices['iPhone 13'], app);
});
