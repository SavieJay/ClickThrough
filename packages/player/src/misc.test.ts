import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { parseVtt } from './vtt';
import { resolveLocale, translator } from './i18n';
import { renderElement, type ElementContext } from './elements';
import { defaultInteraction } from '@clickthrough/shared';

describe('vtt', () => {
  it('parses cues and strips markup', () => {
    const cues = parseVtt(
      'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\n<v Ann>Hello &amp; welcome\n\n00:01:02.5 --> 00:01:04.000\nBye',
    );
    expect(cues).toEqual([
      { start: 1, end: 2.5, text: 'Hello & welcome' },
      { start: 62.5, end: 64, text: 'Bye' },
    ]);
  });
});

describe('i18n', () => {
  it('resolves locales and falls back to English', () => {
    expect(resolveLocale('fr-CA')).toBe('fr');
    expect(resolveLocale('xx', null, 'de')).toBe('de');
    expect(resolveLocale('zz')).toBe('en');
    expect(translator('es')('play')).toBe('Reproducir');
    expect(translator('es')('drawHere')).toMatch(/Drawing canvas/);
    expect(translator('en')('attemptsLeft', { n: 2 })).toBe('2 attempt(s) left');
  });
});

describe('elements', () => {
  const ctx = (): ElementContext => ({
    t: translator('en'),
    merge: (s) => (s ?? '').replace('{{viewer.first_name}}', 'Ada'),
    answer: async () => ({
      isCorrect: true,
      score: 1,
      feedback: null,
      correctAnswer: null,
      attemptsLeft: 0,
      session: null,
      viewer: null,
    }),
    upload: async () => 'k',
    done: () => undefined,
    click: () => undefined,
    recommendation: () => null,
    announce: () => undefined,
    blocking: true,
  });

  it('renders text as text, never HTML', () => {
    const it = defaultInteraction('text', 0, () => 'x1abcdef');
    (it.config as { text: string }).text = '<img src=x onerror=alert(1)> {{viewer.first_name}}';
    const el = renderElement(it, ctx());
    expect(el.textContent).toBe('<img src=x onerror=alert(1)> Ada');
    expect(el.querySelector('img')).toBeNull();
  });

  it('renders accessible questions as labelled dialogs', () => {
    const it = defaultInteraction(
      'question.multiple_choice',
      0,
      () => `x${Math.random().toString(36).slice(2, 10)}`,
    );
    const el = renderElement(it, ctx()) as HTMLElement;
    expect(el.getAttribute('role')).toBe('dialog');
    const labelled = el.getAttribute('aria-labelledby')!;
    expect(el.querySelector(`#${labelled}`)?.textContent).toBe('Your question');
    expect(el.querySelectorAll('input[type=radio]')).toHaveLength(2);
    expect(el.querySelectorAll('label input')).toHaveLength(2);
  });

  it('refuses javascript: links', () => {
    const it = defaultInteraction('image', 0, () => 'x1abcdef');
    Object.assign(it.config, { url: 'javascript:alert(1)', link: 'javascript:alert(1)' });
    const el = renderElement(it, ctx()) as HTMLElement;
    expect(el.querySelector('a')).toBeNull();
    expect(el.tagName).not.toBe('A');
  });
});

describe('bundle budget', () => {
  it('keeps the core SDK and the embed loader small', () => {
    const root = path.resolve(__dirname, '..');
    execFileSync('node', ['scripts/build.mjs'], { cwd: root });
    const gz = (f: string) => gzipSync(readFileSync(path.join(root, 'dist', f))).length;
    expect(existsSync(path.join(root, 'dist/sdk/index.js'))).toBe(true);
    // hls.js and provider SDK adapters are split into lazy chunks.
    expect(gz('sdk/index.js')).toBeLessThan(40 * 1024);
    expect(gz('embed.js')).toBeLessThan(3 * 1024);
    expect(readFileSync(path.join(root, 'dist/sdk/index.js'), 'utf8')).not.toMatch(/ZodError/);
  });
});
