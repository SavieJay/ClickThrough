/**
 * The rules interpreter, free of zod so the player can bundle it cheaply.
 * Conditions are plain JSON evaluated by a fixed set of operators — never eval.
 */
import type { Condition, Operator } from './rules';

export interface RuleFacts {
  answers: Record<string, unknown>;
  correct: Record<string, boolean | undefined>;
  clicked: Record<string, boolean | undefined>;
  viewer: Record<string, unknown>;
  params: Record<string, string>;
  score: number;
  visited: string[];
  variables: Record<string, unknown>;
}

export function emptyFacts(): RuleFacts {
  return {
    answers: {},
    correct: {},
    clicked: {},
    viewer: {},
    params: {},
    score: 0,
    visited: [],
    variables: {},
  };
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
    case 'variable':
      return compare(lookupPath(facts.variables ?? {}, cond.name), cond.op, cond.value);
  }
}
