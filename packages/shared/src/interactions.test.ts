import { describe, expect, it } from 'vitest';
import {
  CLICK_ACTION_LABELS,
  clickActionSchema,
  defaultInteraction,
  INTERACTION_TYPES,
  parseAnswer,
  parseInteraction,
} from './interactions';
import { stripAnswerKeys } from './manifest';
import { renderMergeTags } from './personalize';
import { parseSettings } from './settings';
import { boxAt } from './keyframes';
import { validateBranches } from './branching';

let n = 0;
const newId = () => `id${++n}`;

describe('interaction schemas', () => {
  it('produces a valid default for every type', () => {
    for (const type of INTERACTION_TYPES) {
      const r = parseInteraction(defaultInteraction(type, 3, newId));
      expect(r.success, `${type}: ${JSON.stringify(!r.success && r.issues)}`).toBe(true);
    }
  });
  it('rejects bad configs and ranges', () => {
    const it = defaultInteraction('button', 0, newId);
    const bad = parseInteraction({ ...it, endTime: -1 });
    expect(bad.success).toBe(false);
    const badUrl = parseInteraction({
      ...it,
      config: { label: 'x', action: { type: 'link', url: 'javascript:alert(1)' } },
    });
    expect(badUrl.success).toBe(false);
    const reversed = parseInteraction({ ...it, startTime: 10, endTime: 5 });
    expect(!reversed.success && reversed.issues[0]!.path).toBe('endTime');
    const drawing = parseInteraction({
      ...defaultInteraction('drawing', 0, newId),
      config: {
        viewBox: '0 0 100 100',
        paths: [{ d: 'M0 0 L10 10"/><script>', stroke: '#000', width: 2 }],
      },
    });
    expect(drawing.success).toBe(false);
  });
  it('validates answers by type', () => {
    expect(parseAnswer('question.multiple_choice', { optionIds: ['a'] }).success).toBe(true);
    expect(parseAnswer('question.multiple_choice', { optionIds: [] }).success).toBe(false);
    expect(parseAnswer('question.rating', { value: 11 }).success).toBe(false);
    expect(parseAnswer('text', {}).success).toBe(false);
    expect(parseAnswer('button', { feedback: 'Great video' }).success).toBe(true);
    expect(parseAnswer('hotspot', { lead: { email: 'ada@example.com' } }).success).toBe(true);
    expect(parseAnswer('button', {}).success).toBe(false);
    expect(parseAnswer('button', { lead: { email: 'nope' } }).success).toBe(false);
  });
});

describe('button settings', () => {
  const sample: Record<string, Record<string, unknown>> = {
    continue: {},
    link: { url: 'https://example.com' },
    jump: { time: 4 },
    scene: { sceneId: 's1' },
    modal: { title: 'Hi', body: 'There' },
    image: { url: 'https://example.com/a.png' },
    article: { title: 'Read', body: 'Long text', linkUrl: '' },
    genie: {},
    download: { url: 'https://example.com/a.pdf' },
    switch_video: { videoId: 'vid_2' },
    pause: {},
    menu: { items: [{ id: 'i1', label: 'Pricing', action: { type: 'jump', time: 3 } }] },
    panel: { title: 'More' },
    card: { title: 'Offer', imageUrl: '' },
    clip: { kind: 'audio', url: 'https://example.com/a.mp3' },
    frame: { url: 'https://example.com' },
    email: { to: 'team@example.com', subject: 'Hello' },
    call: { phone: '+1 (555) 010-2000' },
    certificate: {},
    feedback: { prompt: 'What did you think?' },
    ask_ai: { prompt: 'Summarize this video' },
    copy: { text: 'CODE10' },
    language: { lang: 'fr' },
    share: {},
    api: { url: 'https://api.example.com/x?q={{var.q}}', save: [{ path: 'a.b', variable: 'b' }] },
    tip: { text: 'Psst' },
    back: {},
    none: {},
  };
  it('accepts every click action the editor offers', () => {
    for (const type of Object.keys(CLICK_ACTION_LABELS)) {
      const r = clickActionSchema.safeParse({ type, ...sample[type] });
      expect(r.success, `${type}: ${JSON.stringify(!r.success && r.error.issues)}`).toBe(true);
    }
  });
  it('keeps unsafe links and nested menus out', () => {
    const bad = (a: unknown) => clickActionSchema.safeParse(a).success;
    expect(bad({ type: 'frame', url: 'javascript:alert(1)' })).toBe(false);
    expect(bad({ type: 'api', url: 'file:///etc/passwd' })).toBe(false);
    expect(bad({ type: 'call', phone: 'call me' })).toBe(false);
    expect(
      bad({
        type: 'menu',
        items: [{ id: 'i', label: 'x', action: { type: 'menu', items: [] } }],
      }),
    ).toBe(false);
  });
  it('defaults the new button settings for older buttons', () => {
    const it = defaultInteraction('button', 0, newId);
    const r = parseInteraction({ ...it, config: { label: 'Go', action: { type: 'none' } } });
    expect(r.success && r.data.config).toMatchObject({
      pauseAtEnd: false,
      afterClick: 'none',
      devices: 'all',
      variables: [],
      integrations: { hubspot: false, clickfunnels: false, webhooks: false },
    });
  });
  it('strips the server-side request from the playback manifest', () => {
    const it = defaultInteraction('button', 0, newId);
    it.config = {
      ...it.config,
      action: {
        type: 'api',
        method: 'POST',
        url: 'https://api.example.com/x?key=SECRET',
        body: '{"k":"SECRET"}',
        save: [{ path: 'data.tier', variable: 'tier' }],
      },
    } as typeof it.config;
    const out = JSON.stringify(stripAnswerKeys(it));
    expect(out).not.toContain('SECRET');
    expect(out).toContain('"variable":"tier"');
  });
  it('declares unique variables and renders them as merge tags', () => {
    expect(parseSettings({ variables: [{ name: 'score2', initial: '0' }] }).variables).toEqual([
      { name: 'score2', initial: '0' },
    ]);
    // Duplicates make the whole settings object fall back to defaults.
    expect(parseSettings({ variables: [{ name: 'a' }, { name: 'a' }] }).variables).toEqual([]);
    expect(renderMergeTags('Tier: {{var.tier | none}}', { var: { tier: 'gold' } })).toBe(
      'Tier: gold',
    );
    expect(renderMergeTags('Tier: {{var.tier | none}}', {})).toBe('Tier: none');
  });
});

describe('keyframes', () => {
  const base = { x: 0, y: 0, width: 10, height: 10 };
  const ks = [
    { t: 10, x: 0, y: 0, width: 10, height: 10 },
    { t: 20, x: 50, y: 20, width: 20, height: 10 },
  ];
  it('interpolates between keyframes and clamps at the ends', () => {
    expect(boxAt([], 5, base)).toEqual(base);
    expect(boxAt(ks, 0, base)).toEqual(ks[0] && { x: 0, y: 0, width: 10, height: 10 });
    expect(boxAt(ks, 15, base)).toEqual({ x: 25, y: 10, width: 15, height: 10 });
    expect(boxAt(ks, 30, base)).toEqual({ x: 50, y: 20, width: 20, height: 10 });
    expect(boxAt(ks, 15, base, 'step').x).toBe(0);
    expect(boxAt(ks, 12.5, base, 'ease-in-out').x).toBeLessThan(12.5);
  });
});

describe('branch validation', () => {
  const scenes = [
    { id: 'intro', name: 'Intro', startTime: 0, endTime: 60, isStart: true },
    { id: 'a', name: 'A', startTime: 60, endTime: 120, isStart: false },
    { id: 'b', name: 'B', startTime: 120, endTime: 180, isStart: false },
    { id: 'orphan', name: 'Orphan', startTime: 180, endTime: 200, isStart: false },
  ];
  const edges = [
    { id: 'e1', fromInteractionId: 'choice', fromOptionId: 'x', toSceneId: 'a' },
    { id: 'e2', fromInteractionId: 'choice', fromOptionId: 'y', toSceneId: 'b' },
    { id: 'e3', fromSceneId: 'a', toSceneId: 'b' },
  ];
  it('finds unreachable scenes and dead ends', () => {
    const issues = validateBranches(scenes, edges, { choice: 'intro' }, ['b']);
    expect(issues.map((i) => `${i.code}:${i.sceneId}`).sort()).toEqual([
      'dead_end:orphan',
      'unreachable:orphan',
    ]);
  });
  it('flags missing start, bad targets and ranges', () => {
    const issues = validateBranches(
      [{ ...scenes[0]!, isStart: false, endTime: 0 }],
      [{ id: 'x', fromSceneId: 'intro', toSceneId: 'gone' }],
      {},
    );
    expect(issues.map((i) => i.code).sort()).toEqual([
      'bad_range',
      'dead_end',
      'missing_target',
      'no_start',
    ]);
  });
});
