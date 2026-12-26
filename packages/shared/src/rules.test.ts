import { describe, expect, it } from 'vitest';
import {
  conditionSchema,
  emptyFacts,
  evaluate,
  lookupPath,
  referencedInteractions,
  type Condition,
} from './rules';

const facts = {
  ...emptyFacts(),
  answers: { q1: 'b', q2: ['a', 'c'], q3: 'Paris', nps: 9 },
  correct: { q1: true },
  clicked: { btn: true },
  viewer: { email: 'ada@example.com', plan: 'Pro', seats: 12, meta: { region: 'EU' } },
  params: { utm_source: 'newsletter' },
  score: 70,
  visited: ['intro', 'calm'],
  variables: { tier: 'gold', clicks: 3 },
};

describe('rules engine', () => {
  it.each<[string, Condition, boolean]>([
    ['variable eq', { fact: 'variable', name: 'tier', op: 'eq', value: 'Gold' }, true],
    ['variable gt', { fact: 'variable', name: 'clicks', op: 'gt', value: 2 }, true],
    ['variable contains', { fact: 'variable', name: 'tier', op: 'contains', value: 'ol' }, true],
    ['unset variable', { fact: 'variable', name: 'missing', op: 'eq', value: 'x' }, false],
    ['answer eq', { fact: 'answer', interactionId: 'q1', op: 'eq', value: 'b' }, true],
    [
      'answer eq (case-insensitive)',
      { fact: 'answer', interactionId: 'q3', op: 'eq', value: 'paris' },
      true,
    ],
    [
      'multi answer eq as set',
      { fact: 'answer', interactionId: 'q2', op: 'eq', value: ['c', 'a'] },
      true,
    ],
    [
      'multi answer contains',
      { fact: 'answer', interactionId: 'q2', op: 'contains', value: 'c' },
      true,
    ],
    ['answer in list', { fact: 'answer', interactionId: 'q1', op: 'in', value: ['a', 'b'] }, true],
    [
      'answer not_in list',
      { fact: 'answer', interactionId: 'q1', op: 'not_in', value: ['a', 'b'] },
      false,
    ],
    ['nps gte', { fact: 'answer', interactionId: 'nps', op: 'gte', value: 9 }, true],
    ['unanswered not_exists', { fact: 'answer', interactionId: 'zzz', op: 'not_exists' }, true],
    ['unanswered gt is false', { fact: 'answer', interactionId: 'zzz', op: 'gt', value: 0 }, false],
    ['correct', { fact: 'correct', interactionId: 'q1', op: 'eq', value: true }, true],
    ['clicked', { fact: 'clicked', interactionId: 'btn', op: 'eq', value: true }, true],
    ['not clicked', { fact: 'clicked', interactionId: 'other', op: 'eq', value: true }, false],
    ['viewer attr', { fact: 'viewer', path: 'plan', op: 'eq', value: 'pro' }, true],
    ['viewer nested', { fact: 'viewer', path: 'meta.region', op: 'eq', value: 'EU' }, true],
    ['viewer numeric', { fact: 'viewer', path: 'seats', op: 'gt', value: 10 }, true],
    [
      'viewer contains',
      { fact: 'viewer', path: 'email', op: 'contains', value: '@example.com' },
      true,
    ],
    ['param', { fact: 'param', path: 'utm_source', op: 'eq', value: 'newsletter' }, true],
    ['score gte', { fact: 'score', op: 'gte', value: 70 }, true],
    ['score lt', { fact: 'score', op: 'lt', value: 70 }, false],
    ['visited', { fact: 'visited', sceneId: 'calm', op: 'eq', value: true }, true],
  ])('%s', (_name, cond, expected) => {
    expect(evaluate(cond, facts)).toBe(expected);
  });

  it('combines with all / any / not', () => {
    const c: Condition = {
      all: [
        { fact: 'score', op: 'gte', value: 50 },
        {
          any: [
            { fact: 'answer', interactionId: 'q1', op: 'eq', value: 'x' },
            { fact: 'clicked', interactionId: 'btn', op: 'eq', value: true },
          ],
        },
        { not: { fact: 'viewer', path: 'plan', op: 'eq', value: 'free' } },
      ],
    };
    expect(evaluate(c, facts)).toBe(true);
    expect(evaluate({ all: [] }, facts)).toBe(true);
    expect(evaluate({ any: [] }, facts)).toBe(false);
  });

  it('never walks the prototype chain', () => {
    expect(lookupPath({}, '__proto__')).toBeUndefined();
    expect(lookupPath({}, 'constructor.name')).toBeUndefined();
    expect(lookupPath({ a: {} }, 'a.toString')).toBeUndefined();
    expect(evaluate({ fact: 'viewer', path: 'constructor', op: 'exists' }, facts)).toBe(false);
  });

  it('validates rule JSON and rejects unknown shapes', () => {
    expect(
      conditionSchema.safeParse({ fact: 'answer', interactionId: 'q1', op: 'eq', value: 'b' })
        .success,
    ).toBe(true);
    expect(conditionSchema.safeParse({ fact: 'eval', code: 'process.exit()' }).success).toBe(false);
    expect(
      conditionSchema.safeParse({ fact: 'viewer', path: 'a[0]', op: 'eq', value: 1 }).success,
    ).toBe(false);
    expect(
      conditionSchema.safeParse({ all: [{ fact: 'score', op: 'gte', value: 1 }] }).success,
    ).toBe(true);
  });

  it('stops at excessive nesting', () => {
    let c: Condition = { fact: 'score', op: 'gte', value: 0 };
    for (let i = 0; i < 30; i++) c = { not: { not: c } };
    expect(evaluate(c, facts)).toBe(false);
  });

  it('lists referenced interactions', () => {
    expect(
      referencedInteractions({
        any: [
          { fact: 'answer', interactionId: 'a', op: 'exists' },
          { not: { fact: 'clicked', interactionId: 'b', op: 'eq', value: true } },
        ],
      }),
    ).toEqual(['a', 'b']);
  });
});
