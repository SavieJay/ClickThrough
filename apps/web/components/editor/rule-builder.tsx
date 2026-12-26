'use client';

import { Plus, Trash2 } from 'lucide-react';
import {
  INTERACTION_LABELS,
  OPERATORS,
  type Condition,
  type Leaf,
  type RuleAction,
} from '@clickthrough/shared';
import { NO_VARIABLES, useEditor } from './store';
import { Button } from '@/components/ui/button';

const sel = 'h-7 rounded border border-border bg-background px-1 text-xs';
const OP_LABELS: Record<string, string> = {
  eq: 'is',
  neq: 'is not',
  in: 'is any of',
  not_in: 'is none of',
  contains: 'contains',
  not_contains: 'does not contain',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  exists: 'has a value',
  not_exists: 'is empty',
};

type Group = { all: Condition[] } | { any: Condition[] };

function asGroup(c: Condition | undefined): Group {
  if (!c) return { all: [] };
  if ('all' in c || 'any' in c) return c as Group;
  return { all: [c] };
}

function LeafEditor({
  leaf,
  onChange,
  onRemove,
}: {
  leaf: Leaf;
  onChange: (l: Leaf) => void;
  onRemove: () => void;
}) {
  const interactions = useEditor((s) => s.doc.interactions);
  const scenes = useEditor((s) => s.doc.scenes);
  const variables = useEditor((s) => s.doc.settings.variables) ?? NO_VARIABLES;
  const questions = interactions.filter((i) => i.type.startsWith('question.'));
  const clickables = interactions.filter((i) => i.type === 'button' || i.type === 'hotspot');
  const setFact = (fact: Leaf['fact']) => {
    const first = (fact === 'clicked' ? clickables : questions)[0]?.id ?? '';
    const defaults: Record<Leaf['fact'], Leaf> = {
      answer: { fact: 'answer', interactionId: first, op: 'eq', value: '' },
      correct: { fact: 'correct', interactionId: first, op: 'eq', value: true },
      clicked: { fact: 'clicked', interactionId: first, op: 'eq', value: true },
      viewer: { fact: 'viewer', path: 'email', op: 'exists' },
      param: { fact: 'param', path: 'utm_source', op: 'eq', value: '' },
      score: { fact: 'score', op: 'gte', value: 70 },
      visited: { fact: 'visited', sceneId: scenes[0]?.id ?? '', op: 'eq', value: true },
      variable: { fact: 'variable', name: variables[0]?.name ?? 'x', op: 'eq', value: '' },
    };
    onChange(defaults[fact]);
  };
  const needsValue = 'op' in leaf && leaf.op !== 'exists' && leaf.op !== 'not_exists';
  const answerOptions =
    leaf.fact === 'answer' ? interactions.find((i) => i.id === leaf.interactionId) : undefined;
  const mcOptions =
    answerOptions?.type === 'question.multiple_choice'
      ? (answerOptions.config as { options: { id: string; label: string }[] }).options
      : null;

  return (
    <div className="flex flex-wrap items-center gap-1 rounded border border-border p-1.5">
      <select
        aria-label="Condition type"
        className={sel}
        value={leaf.fact}
        onChange={(e) => setFact(e.target.value as Leaf['fact'])}
      >
        <option value="answer">Answer to</option>
        <option value="correct">Answered correctly</option>
        <option value="clicked">Clicked</option>
        <option value="viewer">Viewer attribute</option>
        <option value="param">URL parameter</option>
        <option value="score">Score</option>
        <option value="visited">Visited scene</option>
        <option value="variable">Variable</option>
      </select>
      {leaf.fact === 'variable' && (
        <select
          aria-label="Variable"
          className={sel}
          value={leaf.name}
          onChange={(e) => onChange({ ...leaf, name: e.target.value })}
        >
          {!variables.some((v) => v.name === leaf.name) && (
            <option value={leaf.name}>{leaf.name} (not declared)</option>
          )}
          {variables.map((v) => (
            <option key={v.name} value={v.name}>
              {v.name}
            </option>
          ))}
        </select>
      )}
      {'interactionId' in leaf && (
        <select
          aria-label="Element"
          className={sel}
          value={leaf.interactionId}
          onChange={(e) => onChange({ ...leaf, interactionId: e.target.value } as Leaf)}
        >
          {(leaf.fact === 'clicked' ? clickables : questions).map((i) => (
            <option key={i.id} value={i.id}>
              {i.title || INTERACTION_LABELS[i.type]}
            </option>
          ))}
        </select>
      )}
      {'path' in leaf && (
        <input
          aria-label="Attribute name"
          className={`${sel} w-24`}
          value={leaf.path}
          onChange={(e) =>
            onChange({ ...leaf, path: e.target.value.replace(/[^A-Za-z0-9_.-]/g, '') } as Leaf)
          }
        />
      )}
      {leaf.fact === 'visited' && (
        <select
          aria-label="Scene"
          className={sel}
          value={leaf.sceneId}
          onChange={(e) => onChange({ ...leaf, sceneId: e.target.value })}
        >
          {scenes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      {(leaf.fact === 'answer' ||
        leaf.fact === 'viewer' ||
        leaf.fact === 'param' ||
        leaf.fact === 'variable' ||
        leaf.fact === 'score') && (
        <select
          aria-label="Operator"
          className={sel}
          value={leaf.op}
          onChange={(e) => onChange({ ...leaf, op: e.target.value } as Leaf)}
        >
          {(leaf.fact === 'score' ? ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'] : OPERATORS).map(
            (o) => (
              <option key={o} value={o}>
                {OP_LABELS[o]}
              </option>
            ),
          )}
        </select>
      )}
      {(leaf.fact === 'correct' || leaf.fact === 'clicked' || leaf.fact === 'visited') && (
        <select
          aria-label="Value"
          className={sel}
          value={String(leaf.value)}
          onChange={(e) => onChange({ ...leaf, value: e.target.value === 'true' } as Leaf)}
        >
          <option value="true">yes</option>
          <option value="false">no</option>
        </select>
      )}
      {needsValue &&
        (leaf.fact === 'answer' ||
          leaf.fact === 'viewer' ||
          leaf.fact === 'param' ||
          leaf.fact === 'variable') &&
        (mcOptions ? (
          <select
            aria-label="Value"
            className={sel}
            value={String(leaf.value ?? '')}
            onChange={(e) => onChange({ ...leaf, value: e.target.value } as Leaf)}
          >
            <option value="">—</option>
            {mcOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            aria-label="Value"
            className={`${sel} w-24`}
            value={String(leaf.value ?? '')}
            onChange={(e) => onChange({ ...leaf, value: e.target.value } as Leaf)}
          />
        ))}
      {leaf.fact === 'score' && (
        <input
          aria-label="Score"
          type="number"
          className={`${sel} w-16`}
          value={leaf.value}
          onChange={(e) => onChange({ ...leaf, value: Number(e.target.value) })}
        />
      )}
      <button
        type="button"
        aria-label="Remove condition"
        className="ml-auto rounded p-1 hover:bg-muted"
        onClick={onRemove}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** Edits an all/any group of leaf conditions (one level, which covers most real rules). */
export function ConditionEditor({
  value,
  onChange,
  newLeaf = () => ({ fact: 'score', op: 'gte', value: 50 }),
}: {
  value: Condition | undefined;
  onChange: (c: Condition) => void;
  /** The condition added by "Add condition". */
  newLeaf?: () => Leaf;
}) {
  const group = asGroup(value);
  const mode = 'all' in group ? 'all' : 'any';
  const items = ('all' in group ? group.all : group.any) as Leaf[];
  const emit = (m: 'all' | 'any', list: Condition[]) =>
    onChange(m === 'all' ? { all: list } : { any: list });
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1 text-xs">
        Match
        <select
          aria-label="Match mode"
          className={sel}
          value={mode}
          onChange={(e) => emit(e.target.value as 'all', items)}
        >
          <option value="all">all</option>
          <option value="any">any</option>
        </select>
        of these conditions
      </div>
      {items.map((leaf, i) => (
        <LeafEditor
          key={i}
          leaf={leaf}
          onChange={(l) =>
            emit(
              mode,
              items.map((x, j) => (j === i ? l : x)),
            )
          }
          onRemove={() =>
            emit(
              mode,
              items.filter((_, j) => j !== i),
            )
          }
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => emit(mode, [...items, newLeaf()])}
      >
        <Plus className="h-3.5 w-3.5" /> Add condition
      </Button>
    </div>
  );
}

export function RuleActionEditor({
  value,
  onChange,
  allowVisibility,
}: {
  value: RuleAction;
  onChange: (a: RuleAction) => void;
  allowVisibility?: boolean;
}) {
  const scenes = useEditor((s) => s.doc.scenes);
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      Then
      <select
        aria-label="Action"
        className={sel}
        value={value.type}
        onChange={(e) => {
          const t = e.target.value as RuleAction['type'];
          onChange(
            t === 'jump'
              ? { type: 'jump', time: 0 }
              : t === 'scene'
                ? { type: 'scene', sceneId: scenes[0]?.id ?? '' }
                : t === 'redirect'
                  ? { type: 'redirect', url: 'https://' }
                  : ({ type: t } as RuleAction),
          );
        }}
      >
        {allowVisibility && <option value="show">show this element</option>}
        {allowVisibility && <option value="hide">hide this element</option>}
        <option value="jump">skip to time</option>
        <option value="scene">go to scene</option>
        <option value="redirect">redirect to URL</option>
        <option value="end">end the video</option>
      </select>
      {value.type === 'jump' && (
        <input
          aria-label="Time in seconds"
          type="number"
          className={`${sel} w-16`}
          value={value.time}
          onChange={(e) => onChange({ type: 'jump', time: Number(e.target.value) })}
        />
      )}
      {value.type === 'scene' && (
        <select
          aria-label="Scene"
          className={sel}
          value={value.sceneId}
          onChange={(e) => onChange({ type: 'scene', sceneId: e.target.value })}
        >
          {scenes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      {value.type === 'redirect' && (
        <input
          aria-label="URL"
          className={`${sel} w-40`}
          value={value.url}
          onChange={(e) => onChange({ type: 'redirect', url: e.target.value })}
        />
      )}
    </div>
  );
}
