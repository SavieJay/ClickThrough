import { expect, test, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { signUp, uploadSample } from './helpers';

/** Sets a 0:00.0 time field and commits it. */
async function setTime(panel: Locator, label: string, value: string) {
  const field = panel.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press('Enter');
}

function section(panel: Locator, name: string) {
  return panel.getByRole('group', { name, exact: true });
}

async function openSection(panel: Locator, name: string) {
  const header = panel.getByRole('button', { name: new RegExp(`^${name}`) });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  return section(panel, name);
}

/**
 * Two buttons built in the Button panel:
 * - "Start" (0:01–0:04) holds the video at 0:04 until clicked, then adds 1 to `points` and hides.
 * - "Bonus" (0:05–0:10) is shown only when points = 1 and opens a message that uses the variable.
 */
async function buildButtons(page: Page) {
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  const panel = inspector.getByRole('group', { name: 'Button settings' });
  const addButton = () =>
    page.getByRole('navigation', { name: 'Add element' }).getByRole('button', { name: 'Button' });

  await addButton().click();
  await setTime(panel, 'Show at', '0:01');
  await setTime(panel, 'Hide at', '0:04');
  await panel
    .getByLabel('Pause', { exact: true })
    .selectOption({ label: 'At hide time (waits for a click)' });
  await setTime(panel, 'Show at', 'soon');
  await expect(panel.getByText('Use minutes:seconds, like 1:05.5')).toBeVisible();
  await setTime(panel, 'Show at', '1');
  await panel.getByLabel('Button text', { exact: true }).fill('Start');
  await panel
    .getByLabel('Click action', { exact: true })
    .selectOption({ label: 'Continue playing' });

  const settings = await openSection(panel, 'Settings');
  await settings.getByLabel('Spotlight', { exact: true }).check();
  await settings
    .getByLabel('After the click', { exact: true })
    .selectOption({ label: 'Hide the button' });
  await settings.getByLabel('Label', { exact: true }).fill('Start CTA');

  const variables = await openSection(panel, 'Variables');
  await variables.getByRole('button', { name: 'Change a variable' }).click();
  await variables.getByLabel('New variable name', { exact: true }).fill('points');
  await variables.getByRole('button', { name: 'Create' }).click();
  await variables.getByLabel('Value', { exact: true }).selectOption({ label: 'Increment (+1)' });

  await addButton().click();
  await expect(panel.getByLabel('Button text', { exact: true })).toHaveValue(/.+/);
  await setTime(panel, 'Show at', '0:05');
  await setTime(panel, 'Hide at', '0:10');
  await panel.getByLabel('Button text', { exact: true }).fill('Bonus');
  await panel.getByLabel('Click action', { exact: true }).selectOption({ label: 'Show a message' });
  await panel.getByLabel('Title', { exact: true }).fill('Nice work');
  await panel.getByLabel('Message', { exact: true }).fill('You have {{var.points}} point.');

  const logic = await openSection(panel, 'Conditional logic');
  await logic.getByLabel('Use a condition?', { exact: true }).check();
  await expect(logic.getByLabel('Rule', { exact: true })).toHaveValue('show');
  await expect(logic.getByLabel('Variable', { exact: true })).toHaveValue('points');
  await logic.getByLabel('Value', { exact: true }).fill('1');

  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });
  const a11y = await new AxeBuilder({ page })
    .include('[aria-label="Inspector"]')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(a11y.violations).toEqual([]);
}

test('Button panel: build, save and reload a held button with variables and a condition', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await signUp(page, 'buttons');
  const card = await uploadSample(page);
  await card.click();
  await page.getByRole('link', { name: 'Edit interactions' }).click();
  await expect(page.getByText('All changes saved')).toBeVisible();
  await buildButtons(page);

  // Everything survives a reload; times read back as m:ss.t.
  await page.reload();
  await expect(page.getByText('All changes saved')).toBeVisible();
  await page.getByRole('button', { name: 'Start CTA', exact: true }).click();
  const panel = page.getByRole('group', { name: 'Button settings' });
  await expect(panel.getByLabel('Show at', { exact: true })).toHaveValue('0:01.0');
  await expect(panel.getByLabel('Hide at', { exact: true })).toHaveValue('0:04.0');
  await expect(panel.getByLabel('Pause', { exact: true })).toHaveValue('hide');
  await expect(section(panel, 'Variables').getByLabel('Variable', { exact: true })).toHaveValue(
    'points',
  );

  await page.getByRole('button', { name: 'Publish' }).click();
  const share = page.getByRole('dialog', { name: 'Publish & share' });
  await share.getByRole('button', { name: 'Publish' }).click();
  const link = share.getByRole('textbox', { name: 'Share link' });
  await expect(link).toHaveValue(/\/v\/[A-Za-z0-9_-]+$/);
  const publicId = (await link.inputValue()).split('/').pop()!;

  // An anonymous viewer.
  const viewer = await browser.newContext();
  const v = await viewer.newPage();
  await v.goto(`/v/${publicId}`);
  const player = v.getByRole('region', { name: /Interactive video/ });
  await player.getByRole('button', { name: 'Play' }).first().click();

  // The video waits at 0:04 until "Start" is clicked; Play alone doesn't continue.
  const start = player.getByRole('button', { name: 'Start', exact: true });
  await expect(start).toBeVisible({ timeout: 10_000 });
  await expect(player.getByText('Click the button to continue.')).toBeAttached({
    timeout: 10_000,
  });
  const video = player.locator('video');
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
  expect(await video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeGreaterThan(3.5);
  await expect(start).toBeVisible();
  await start.click({ force: true });
  await expect(start).toBeHidden();
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false);

  // points = 1, so "Bonus" shows and its message fills in the variable.
  const bonus = player.getByRole('button', { name: 'Bonus', exact: true });
  await expect(bonus).toBeVisible({ timeout: 10_000 });
  await bonus.click({ force: true });
  const message = v.getByRole('dialog', { name: 'Nice work' });
  await expect(message).toBeVisible();
  await expect(message.getByText('You have 1 point.')).toBeVisible();
  await v.keyboard.press('Escape');
  await expect(message).toBeHidden();
  await viewer.close();
});
