import { describe, expect, it } from 'vitest';
import {
  defaultInteraction,
  parseSettings,
  parseTheme,
  type Interaction,
  type PlayerManifest,
} from '@clickthrough/shared';
import { Runtime } from './runtime';

let n = 0;
const id = () => `id_${++n}`;

function manifest(
  p: Omit<Partial<PlayerManifest>, 'settings'> & { settings?: Record<string, unknown> } = {},
): PlayerManifest {
  return {
    video: {
      id: 'v',
      publicId: 'pub1',
      title: 'T',
      durationSec: 100,
      playback: { kind: 'mp4', url: 'https://x/v.mp4' },
      captions: [],
      poster: null,
      sprite: null,
    },
    interactions: [],
    scenes: [],
    edges: [],
    workspace: { name: 'W', hideBranding: false },
    viewer: null,
    hasTranscript: false,
    lang: null,
    translations: [],
    genie: { enabled: false, greeting: null },
    ...p,
    settings: parseSettings(p.settings ?? {}),
    theme: parseTheme({}),
  };
}

const play = (rt: Runtime, from: number, to: number, step = 0.25) => {
  const out = [];
  for (let t = from; t <= to + 1e-9; t += step) {
    const r = rt.tick(Math.round(t * 100) / 100);
    if (r.pauseOn || r.navigate) out.push({ t: Math.round(t * 100) / 100, ...r });
  }
  return out;
};

describe('Runtime', () => {
  it('pauses once on blocking elements and shows elements in their window', () => {
    const q = defaultInteraction('question.multiple_choice', 10, id);
    const txt = defaultInteraction('text', 5, id);
    const rt = new Runtime(manifest({ interactions: [q, txt] }));
    const events = play(rt, 0, 20);
    expect(events).toHaveLength(1);
    expect(events[0]!.pauseOn?.id).toBe(q.id);
    expect(rt.visibleAt(6).map((i) => i.id)).toEqual([txt.id]);
    expect(rt.visibleAt(30)).toEqual([]);
    // Seeking back re-arms the pause.
    rt.seeked(2);
    expect(play(rt, 2, 12)[0]!.pauseOn?.id).toBe(q.id);
  });

  it('applies conditional visibility from answers and URL params', () => {
    const q = defaultInteraction('question.true_false', 1, id);
    q.endTime = 2;
    const shown = defaultInteraction('text', 5, id);
    shown.conditions = {
      when: { fact: 'answer', interactionId: q.id, op: 'eq', value: true },
      then: { type: 'show' },
      otherwise: { type: 'hide' },
    };
    const vip = defaultInteraction('text', 5, id);
    vip.conditions = {
      when: { fact: 'param', path: 'plan', op: 'eq', value: 'pro' },
      then: { type: 'show' },
      otherwise: { type: 'hide' },
    };
    const rt = new Runtime(manifest({ interactions: [q, shown, vip] }), { plan: 'pro' });
    expect(rt.visibleAt(6).map((i) => i.id)).toEqual([vip.id]);
    rt.record(q, { answer: { value: true }, fact: true, isCorrect: null, attemptsLeft: 0 });
    expect(
      rt
        .visibleAt(6)
        .map((i) => i.id)
        .sort(),
    ).toEqual([shown.id, vip.id].sort());
  });

  it('branches from answer options to scenes and follows scene "then" edges', () => {
    const intro = {
      id: 'sIntro',
      name: 'Intro',
      startTime: 0,
      endTime: 20,
      isStart: true,
      posX: 0,
      posY: 0,
    };
    const a = { id: 'sA', name: 'A', startTime: 20, endTime: 40, isStart: false, posX: 0, posY: 0 };
    const b = { id: 'sB', name: 'B', startTime: 40, endTime: 60, isStart: false, posX: 0, posY: 0 };
    const end = {
      id: 'sEnd',
      name: 'End',
      startTime: 60,
      endTime: 100,
      isStart: false,
      posX: 0,
      posY: 0,
    };
    const q = defaultInteraction(
      'question.multiple_choice',
      10,
      id,
    ) as Interaction<'question.multiple_choice'>;
    q.sceneId = intro.id;
    const [optA, optB] = q.config.options;
    const inB = defaultInteraction('question.free_text', 45, id);
    inB.sceneId = b.id;
    const rt = new Runtime(
      manifest({
        interactions: [q, inB],
        scenes: [intro, a, b, end],
        edges: [
          { id: 'e1', fromInteractionId: q.id, fromOptionId: optA!.id, toSceneId: a.id },
          { id: 'e2', fromInteractionId: q.id, fromOptionId: optB!.id, toSceneId: b.id },
          { id: 'e3', fromSceneId: a.id, toSceneId: end.id },
          { id: 'e4', fromSceneId: b.id, toSceneId: end.id },
        ],
      }),
    );
    expect(rt.scene?.id).toBe('sIntro');
    expect(rt.afterAnswer(q, [optA!.id])).toEqual({ type: 'seek', time: 20, sceneId: 'sA' });
    rt.enterScene('sA');
    rt.seeked(20);
    // Scene A plays to its end and jumps to End; B's question never triggers.
    const ev = play(rt, 20, 41);
    expect(ev).toEqual([
      { t: 40, pauseOn: null, navigate: { type: 'seek', time: 60, sceneId: 'sEnd' } },
    ]);
    expect(rt.visibleAt(45)).toEqual([]);
    // Viewer can't seek outside the current scene.
    expect(rt.allowedSeek(90, 25)).toBe(40);
    expect(rt.facts.visited).toEqual(['sIntro', 'sA']);
  });

  it('ends at a dead-end scene and treats the last scene as terminal', () => {
    const s1 = { id: 's1', name: '1', startTime: 0, endTime: 30, isStart: true, posX: 0, posY: 0 };
    const s2 = {
      id: 's2',
      name: '2',
      startTime: 30,
      endTime: 100,
      isStart: false,
      posX: 0,
      posY: 0,
    };
    const rt = new Runtime(manifest({ scenes: [s1, s2] }));
    expect(play(rt, 0, 31)).toEqual([{ t: 30, pauseOn: null, navigate: { type: 'end' } }]);
  });

  it('enforces seek restrictions and must-answer elements', () => {
    const q = defaultInteraction('question.free_text', 50, id);
    (q.config as { mustAnswerToContinue: boolean }).mustAnswerToContinue = true;
    const rt = new Runtime(manifest({ interactions: [q], settings: { preventSkipAhead: true } }));
    play(rt, 0, 20);
    expect(rt.allowedSeek(80, 20)).toBe(20);
    expect(rt.allowedSeek(5, 20)).toBe(5);
    const free = new Runtime(manifest({ interactions: [q] }));
    expect(free.allowedSeek(80, 10)).toBe(50);
    free.record(q, { answer: { text: 'x' }, fact: 'x', isCorrect: null, attemptsLeft: 0 });
    expect(free.allowedSeek(80, 10)).toBe(80);
    const locked = new Runtime(manifest({ settings: { disableSeeking: true } }));
    expect(locked.allowedSeek(80, 10)).toBe(10);
  });

  it('fires time rules, interaction rules and end rules', () => {
    const q = defaultInteraction('question.true_false', 5, id);
    const rt = new Runtime(
      manifest({
        interactions: [q],
        settings: {
          rules: [
            {
              id: 'r1',
              trigger: { on: 'time', time: 3 },
              when: { fact: 'param', path: 'skip', op: 'eq', value: 'yes' },
              then: { type: 'jump', time: 30 },
            },
            {
              id: 'r2',
              trigger: { on: 'interaction', interactionId: q.id },
              when: { fact: 'correct', interactionId: q.id, op: 'eq', value: false },
              then: { type: 'jump', time: 0 },
            },
            {
              id: 'r3',
              trigger: { on: 'end' },
              when: { fact: 'score', op: 'lt', value: 50 },
              then: { type: 'redirect', url: 'https://example.com/review' },
            },
          ],
        },
      }),
      { skip: 'yes' },
    );
    expect(play(rt, 0, 4)[0]!.navigate).toEqual({ type: 'seek', time: 30 });
    rt.record(q, { answer: { value: true }, fact: true, isCorrect: false, attemptsLeft: 0 });
    expect(rt.afterAnswer(q)).toEqual({ type: 'seek', time: 0 });
    expect(rt.atEnd()).toEqual({ type: 'redirect', url: 'https://example.com/review' });
    rt.setScore(80);
    expect(rt.atEnd()).toBeNull();
  });

  it('recommends quiz results, reports missing required answers and interpolates hotspots', () => {
    const q = defaultInteraction(
      'question.multiple_choice',
      5,
      id,
    ) as Interaction<'question.multiple_choice'>;
    q.config.required = true;
    q.config.options[0]!.outcomes = { starter: 3, pro: 1 };
    q.config.options[1]!.outcomes = { pro: 5 };
    const hs = defaultInteraction('hotspot', 0, id) as Interaction<'hotspot'>;
    hs.config.keyframes = [
      { t: 0, x: 0, y: 0, width: 10, height: 10 },
      { t: 10, x: 50, y: 20, width: 10, height: 10 },
    ];
    const rt = new Runtime(manifest({ interactions: [q, hs] }));
    expect(rt.missingRequired().map((i) => i.id)).toEqual([q.id]);
    rt.record(q, {
      answer: { optionIds: [q.config.options[1]!.id] },
      fact: q.config.options[1]!.id,
      isCorrect: null,
      attemptsLeft: 0,
    });
    expect(rt.recommendation(['starter', 'pro'])).toBe('pro');
    expect(rt.missingRequired()).toEqual([]);
    expect(rt.boxOf(hs, 5)).toMatchObject({ x: 25, y: 10 });
  });

  it('holds a button at its end time until it is clicked', () => {
    const b = defaultInteraction('button', 2, id);
    b.endTime = 6;
    (b.config as { pauseAtEnd: boolean }).pauseAtEnd = true;
    const rt = new Runtime(manifest({ interactions: [b] }));
    let hold = null;
    for (let t = 0; t <= 8 && !hold; t += 0.25) hold = rt.tick(t).holdOn ?? null;
    expect(hold?.id).toBe(b.id);
    // Still on screen after its end time while held.
    expect(rt.visibleAt(6.5).map((i) => i.id)).toEqual([b.id]);
    rt.click(b);
    expect(rt.visibleAt(6.5)).toEqual([]);
    // A clicked button doesn't hold again after a replay.
    rt.seeked(0);
    let again = null;
    for (let t = 0; t <= 8; t += 0.25) again ??= rt.tick(t).holdOn ?? null;
    expect(again).toBeNull();
  });

  it('shows device-limited buttons only on that kind of device', () => {
    const b = defaultInteraction('button', 0, id);
    (b.config as { devices: string }).devices = 'mobile';
    b.pauseVideo = true;
    const desk = new Runtime(manifest({ interactions: [b] }), {}, { device: 'desktop' });
    const phone = new Runtime(manifest({ interactions: [b] }), {}, { device: 'mobile' });
    expect(desk.visibleAt(1)).toEqual([]);
    expect(phone.visibleAt(1).map((i) => i.id)).toEqual([b.id]);
    expect(play(desk, 0, 3)).toEqual([]);
    expect(play(phone, 0, 3)[0]?.pauseOn?.id).toBe(b.id);
  });

  it('sets, copies and adds to variables, and conditions read them', () => {
    const b = defaultInteraction('button', 0, id);
    b.conditions = {
      when: { fact: 'variable', name: 'count', op: 'gte', value: 2 },
      then: { type: 'show' },
      otherwise: { type: 'hide' },
    };
    const rt = new Runtime(
      manifest({
        interactions: [b],
        settings: { variables: [{ name: 'count', initial: '0' }, { name: 'tier' }] },
      }),
    );
    expect(rt.variables).toEqual({ count: '0', tier: '' });
    expect(rt.visibleAt(1)).toEqual([]);
    rt.assign(
      [
        { name: 'count', mode: 'add', value: '' },
        { name: 'count', mode: 'add', value: '1' },
        { name: 'tier', mode: 'set', value: 'Hi {{x}}' },
        { name: 'copy', mode: 'copy', value: 'count' },
      ],
      (s) => s.replace('{{x}}', 'there'),
    );
    expect(rt.variables).toEqual({ count: 2, tier: 'Hi there', copy: 2 });
    expect(rt.visibleAt(1).map((i) => i.id)).toEqual([b.id]);
    rt.setVariables({ plan: { a: 1 }, ok: true, 'Bad-Name': 'x' });
    expect(rt.variables).toMatchObject({ plan: '{"a":1}', ok: true });
    expect(rt.variables).not.toHaveProperty('Bad-Name');
  });

  it('lists progress-bar markers for buttons that ask for one', () => {
    const b = defaultInteraction('button', 12, id);
    (b.config as { marker: boolean }).marker = true;
    b.title = 'Book';
    const rt = new Runtime(manifest({ interactions: [b, defaultInteraction('button', 3, id)] }));
    expect(rt.markers()).toEqual([{ time: 12, label: 'Book' }]);
  });
});
