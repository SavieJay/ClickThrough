import { describe, expect, it } from 'vitest';
import {
  defaultInteraction,
  INTERACTION_TYPES,
  parseAnswer,
  parseInteraction,
} from './interactions';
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
