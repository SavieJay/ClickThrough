'use client';

import type { Interaction, RuleAction } from '@clickthrough/shared';
import { Button } from '@/components/ui/button';
import { ConditionEditor, RuleActionEditor } from './rule-builder';
import { useEditor } from './store';

/** Show, hide or redirect an element based on facts (the Logic tab). */
export function LogicEditor({ item }: { item: Interaction }) {
  const update = useEditor((s) => s.updateInteraction);
  const c = item.conditions;
  const set = (conditions: Interaction['conditions']) =>
    update(item.id, { conditions }, `logic:${item.id}`);
  if (!c)
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p className="text-muted-foreground">
          Show, hide or redirect based on earlier answers, clicks, score, viewer data or URL
          parameters.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            set({ when: { all: [] }, then: { type: 'show' }, otherwise: { type: 'hide' } })
          }
        >
          Add condition
        </Button>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <ConditionEditor value={c.when} onChange={(when) => set({ ...c, when })} />
      <RuleActionEditor
        allowVisibility
        value={c.then}
        onChange={(then: RuleAction) => set({ ...c, then })}
      />
      <div className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">Otherwise</span>
        <RuleActionEditor
          allowVisibility
          value={c.otherwise ?? { type: 'hide' }}
          onChange={(otherwise) => set({ ...c, otherwise })}
        />
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={() => set(null)}>
        Remove logic
      </Button>
    </div>
  );
}
