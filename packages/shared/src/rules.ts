import { z } from 'zod';

/**
 * A small, safe rules engine. Rules are plain JSON evaluated by a fixed set of
 * operators — there is no eval, no dynamic property access beyond a dotted path
 * lookup into known fact objects, and no prototype traversal.
 */

export const OPERATORS = [
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
  'not_contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'exists',
  'not_exists',
] as const;
export type Operator = (typeof OPERATORS)[number];

const scalar = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);
const operand = z.union([scalar, z.array(scalar).max(100)]);

export const leafSchema = z.discriminatedUnion('fact', [
  /** The answer given to a question (option id(s), text, number). */
  z.object({
    fact: z.literal('answer'),
    interactionId: z.string().max(64),
    op: z.enum(OPERATORS),
    value: operand.optional(),
  }),
  /** Whether the answer to a question was correct. */
  z.object({
    fact: z.literal('correct'),
    interactionId: z.string().max(64),
    op: z.enum(['eq', 'neq']),
    value: z.boolean(),
  }),
  /** Whether a button/hotspot was clicked. */
  z.object({
    fact: z.literal('clicked'),
    interactionId: z.string().max(64),
    op: z.enum(['eq', 'neq']),
    value: z.boolean(),
  }),
  /** Viewer attribute (email, name, first_name, or custom attribute key). */
  z.object({
    fact: z.literal('viewer'),
    path: z.string().regex(/^[A-Za-z0-9_.]{1,100}$/),
    op: z.enum(OPERATORS),
    value: operand.optional(),
  }),
  /** URL query parameter on the page the video was opened from. */
  z.object({
    fact: z.literal('param'),
    path: z.string().regex(/^[A-Za-z0-9_\-.]{1,100}$/),
    op: z.enum(OPERATORS),
    value: operand.optional(),
  }),
  /** Running score in the session. */
  z.object({
    fact: z.literal('score'),
    op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte']),
    value: z.number(),
  }),
  /** A scene has been visited in this session. */
  z.object({
    fact: z.literal('visited'),
    sceneId: z.string().max(64),
    op: z.enum(['eq', 'neq']),
    value: z.boolean(),
  }),
]);
export type Leaf = z.infer<typeof leafSchema>;

export type Condition = Leaf | { all: Condition[] } | { any: Condition[] } | { not: Condition };

export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    leafSchema,
    z.object({ all: z.array(conditionSchema).max(50) }),
    z.object({ any: z.array(conditionSchema).max(50) }),
    z.object({ not: conditionSchema }),
  ]),
);

/** What a rule does when its condition matches. */
export const ruleActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('show') }),
  z.object({ type: z.literal('hide') }),
  z.object({ type: z.literal('jump'), time: z.number().min(0) }),
  z.object({ type: z.literal('scene'), sceneId: z.string().max(64) }),
  z.object({
    type: z.literal('redirect'),
    url: z
      .string()
      .max(2048)
      .url()
      .refine((u) => /^https?:\/\//i.test(u), 'Only http(s) URLs are allowed'),
  }),
  z.object({ type: z.literal('end') }),
]);
export type RuleAction = z.infer<typeof ruleActionSchema>;

/**
 * Interaction-level conditions: control visibility (show/hide) or, when the
 * interaction would appear, skip/redirect instead.
 */
export const interactionConditionsSchema = z
  .object({
    when: conditionSchema,
    then: ruleActionSchema,
    otherwise: ruleActionSchema.optional(),
  })
  .nullable();
export type InteractionConditions = z.infer<typeof interactionConditionsSchema>;

/** Video-level rules: evaluated at a timecode or after an interaction is answered/clicked. */
export const videoRuleSchema = z.object({
  id: z.string().max(64),
  name: z.string().max(120).optional(),
  trigger: z.discriminatedUnion('on', [
    z.object({ on: z.literal('time'), time: z.number().min(0) }),
    z.object({ on: z.literal('interaction'), interactionId: z.string().max(64) }),
    z.object({ on: z.literal('end') }),
  ]),
  when: conditionSchema,
  then: ruleActionSchema,
});
export type VideoRule = z.infer<typeof videoRuleSchema>;

export interface RuleFacts {
  answers: Record<string, unknown>;
  correct: Record<string, boolean | undefined>;
  clicked: Record<string, boolean | undefined>;
  viewer: Record<string, unknown>;
  params: Record<string, string>;
  score: number;
  visited: string[];
}

export function emptyFacts(): RuleFacts {
  return { answers: {}, correct: {}, clicked: {}, viewer: {}, params: {}, score: 0, visited: [] };
}

/** Safe dotted-path lookup: own, non-prototype properties only. */
export function lookupPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined;
    if (
      cur === null ||
      typeof cur !== 'object' ||
      !Object.prototype.hasOwnProperty.call(cur, key)
    ) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v);

function looseEq(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' || typeof b === 'number') {
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
  }
  return norm(a) === norm(b);
}

export function compare(actual: unknown, op: Operator, expected: unknown): boolean {
  const isEmpty =
    actual === undefined ||
    actual === null ||
    actual === '' ||
    (Array.isArray(actual) && actual.length === 0);
  switch (op) {
    case 'exists':
      return !isEmpty;
    case 'not_exists':
      return isEmpty;
    case 'eq':
      if (Array.isArray(actual)) {
        // multi-select answers: equal as sets
        const exp = Array.isArray(expected) ? expected : [expected];
        return actual.length === exp.length && actual.every((a) => exp.some((e) => looseEq(a, e)));
      }
      return looseEq(actual, expected);
    case 'neq':
      return !compare(actual, 'eq', expected);
    case 'in': {
      const list = Array.isArray(expected) ? expected : [expected];
      return Array.isArray(actual)
        ? actual.some((a) => list.some((e) => looseEq(a, e)))
        : list.some((e) => looseEq(actual, e));
    }
    case 'not_in':
      return !compare(actual, 'in', expected);
    case 'contains':
      if (Array.isArray(actual)) return actual.some((a) => looseEq(a, expected));
      return typeof actual === 'string' && typeof expected === 'string'
        ? actual.toLowerCase().includes(expected.toLowerCase())
        : false;
    case 'not_contains':
      return !compare(actual, 'contains', expected);
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const a = Number(actual);
      const b = Number(expected);
      if (actual === undefined || actual === null || Number.isNaN(a) || Number.isNaN(b))
        return false;
      return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;
    }
  }
}

const MAX_DEPTH = 20;
class TooDeep extends Error {}

/** Evaluate a condition. Malformed or over-deep conditions fail closed (false). */
export function evaluate(cond: Condition, facts: RuleFacts): boolean {
  try {
    return evalNode(cond, facts, 0);
  } catch (err) {
    if (err instanceof TooDeep) return false;
    throw err;
  }
}

function evalNode(cond: Condition, facts: RuleFacts, depth: number): boolean {
  if (depth > MAX_DEPTH) throw new TooDeep();
  if ('all' in cond) return cond.all.every((c) => evalNode(c, facts, depth + 1));
  if ('any' in cond) return cond.any.some((c) => evalNode(c, facts, depth + 1));
  if ('not' in cond) return !evalNode(cond.not, facts, depth + 1);
  switch (cond.fact) {
    case 'answer':
      return compare(facts.answers[cond.interactionId], cond.op, cond.value);
    case 'correct':
      return compare(facts.correct[cond.interactionId] ?? false, cond.op, cond.value);
    case 'clicked':
      return compare(facts.clicked[cond.interactionId] ?? false, cond.op, cond.value);
    case 'viewer':
      return compare(lookupPath(facts.viewer, cond.path), cond.op, cond.value);
    case 'param':
      return compare(lookupPath(facts.params, cond.path), cond.op, cond.value);
    case 'score':
      return compare(facts.score, cond.op, cond.value);
    case 'visited':
      return compare(facts.visited.includes(cond.sceneId), cond.op, cond.value);
  }
}

/** Interaction ids referenced by a condition (for validation and dependency display). */
export function referencedInteractions(cond: Condition): string[] {
  if ('all' in cond) return cond.all.flatMap(referencedInteractions);
  if ('any' in cond) return cond.any.flatMap(referencedInteractions);
  if ('not' in cond) return referencedInteractions(cond.not);
  return 'interactionId' in cond ? [cond.interactionId] : [];
}
