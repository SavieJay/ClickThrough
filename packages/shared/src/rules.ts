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
  /** A session variable (set by button clicks or API requests). */
  z.object({
    fact: z.literal('variable'),
    name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    op: z.enum(OPERATORS),
    value: operand.optional(),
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

export { compare, emptyFacts, evaluate, lookupPath, type RuleFacts } from './rules-engine';

/** Interaction ids referenced by a condition (for validation and dependency display). */
export function referencedInteractions(cond: Condition): string[] {
  if ('all' in cond) return cond.all.flatMap(referencedInteractions);
  if ('any' in cond) return cond.any.flatMap(referencedInteractions);
  if ('not' in cond) return referencedInteractions(cond.not);
  return 'interactionId' in cond ? [cond.interactionId] : [];
}
