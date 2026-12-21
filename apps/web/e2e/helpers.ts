import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

export function sampleVideo(): string {
  const dir = path.resolve(__dirname, '../test-results/.fixtures');
  const file = path.join(dir, 'e2e-sample.mp4');
  if (existsSync(file)) return file;
  mkdirSync(dir, { recursive: true });
  execFileSync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=320x240:rate=24:duration=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=12',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    file,
  ]);
  return file;
}

export async function signUp(page: Page, prefix = 'e2e') {
  const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Your name').fill('E2E Tester');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password (10+ characters)').fill('correct-horse-battery');
  await page.getByRole('button', { name: /^(Start free trial|Create account)$/ }).click();
  await page.getByRole('heading', { name: 'Videos' }).waitFor();
  return email;
}

/** Upload the sample video from the library and wait until it is processed. */
export async function uploadSample(page: Page) {
  await page.getByRole('button', { name: 'Upload' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload videos' });
  await dialog.locator('input[type=file]').setInputFiles(sampleVideo());
  await dialog.getByText('Uploaded — processing').waitFor({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  const card = page.getByRole('link', { name: /e2e-sample/ });
  await card.getByText('Ready').waitFor({ timeout: 60_000 });
  return card;
}
