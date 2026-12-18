import { describe, expect, it } from 'vitest';
import { recommend, scoreAnswer, sessionScore } from './scoring';
import type { Interaction } from './interactions';

const mc = {
  id: 'mc',
  type: 'question.multiple_choice',
  config: {
    prompt: 'p',
    points: 10,
    options: [
      { id: 'a', label: 'A', correct: true },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C', correct: true },
    ],
  },
} as unknown as Interaction;
const tf = {
  id: 'tf',
  type: 'question.true_false',
  config: { prompt: 'p', points: 5, correct: false },
} as unknown as Interaction;
const ft = {
  id: 'ft',
  type: 'question.free_text',
  config: { prompt: 'p', points: 5, acceptedAnswers: ['Paris', 'paris france'] },
} as unknown as Interaction;
const survey = {
  id: 'rate',
  type: 'question.rating',
  config: { prompt: 'p', points: 0 },
} as unknown as Interaction;

describe('scoring', () => {
  it('grades multiple choice as an exact set', () => {
    expect(scoreAnswer(mc, { optionIds: ['a', 'c'] })).toEqual({
      isCorrect: true,
      score: 10,
      maxScore: 10,
    });
    expect(scoreAnswer(mc, { optionIds: ['a'] })).toEqual({
      isCorrect: false,
      score: 0,
      maxScore: 10,
    });
    expect(scoreAnswer(mc, { optionIds: ['a', 'b', 'c'] }).isCorrect).toBe(false);
  });
  it('grades true/false and free text', () => {
    expect(scoreAnswer(tf, { value: false }).isCorrect).toBe(true);
    expect(scoreAnswer(tf, { value: true }).score).toBe(0);
    expect(scoreAnswer(ft, { text: '  PARIS ' }).isCorrect).toBe(true);
    expect(scoreAnswer(ft, { text: 'Paris  France' }).isCorrect).toBe(true);
    expect(scoreAnswer(ft, { text: 'Lyon' }).isCorrect).toBe(false);
  });
  it('treats questions without correct answers as ungraded', () => {
    expect(scoreAnswer(survey, { value: 4 })).toEqual({ isCorrect: null, score: 0, maxScore: 0 });
  });
  it('aggregates a session score and pass/fail', () => {
    const latest = new Map([
      ['mc', { isCorrect: true, score: 10 }],
      ['tf', { isCorrect: false, score: 0 }],
      ['rate', { isCorrect: null, score: 0 }],
    ]);
    const s = sessionScore([mc, tf, ft, survey], latest, 50);
    expect(s).toEqual({
      score: 10,
      maxScore: 20,
      percent: 50,
      passed: true,
      answered: 3,
      correct: 1,
    });
    expect(sessionScore([mc, tf, ft], latest, 70).passed).toBe(false);
    expect(sessionScore([survey], new Map(), 70)).toMatchObject({ percent: null, passed: null });
  });
  it('recommends a product from weighted answers', () => {
    const q1 = {
      id: 'q1',
      type: 'question.multiple_choice',
      config: {
        options: [
          { id: 'x', label: 'x', outcomes: { basic: 2 } },
          { id: 'y', label: 'y', outcomes: { pro: 3 } },
        ],
      },
    } as unknown as Interaction;
    const q2 = {
      id: 'q2',
      type: 'question.multiple_choice',
      config: { options: [{ id: 'z', label: 'z', outcomes: { basic: 2, pro: -1 } }] },
    } as unknown as Interaction;
    const r = recommend(
      [q1, q2],
      new Map([
        ['q1', { optionIds: ['y'] }],
        ['q2', { optionIds: ['z'] }],
      ]),
      ['basic', 'pro'],
    );
    expect(r).toEqual({ resultId: 'basic', totals: { basic: 2, pro: 2 } });
    const r2 = recommend([q1], new Map([['q1', { optionIds: ['y'] }]]), ['basic', 'pro']);
    expect(r2.resultId).toBe('pro');
  });
});
