'use client';

import { useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import {
  INTERACTION_LABELS,
  isBlocking,
  type Interaction,
  type InteractionStyle,
  type RuleAction,
} from '@clickthrough/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ConfigEditor } from './config-editors';
import { ColorField, NumberField, Row, Section, SelectField, TextField, Toggle } from './fields';
import { ConditionEditor, RuleActionEditor } from './rule-builder';
import { newId, useEditor } from './store';

const ANIMS = [
  'none',
  'fade',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'zoom',
] as const;

export function duplicateInteraction(id: string) {
  const st = useEditor.getState();
  const src = st.doc.interactions.find((i) => i.id === id);
  if (!src) return;
  const copy: Interaction = {
    ...structuredClone(src),
    id: newId(),
    x: Math.min(src.x + 3, 95),
    y: Math.min(src.y + 3, 95),
    title: `${src.title ?? INTERACTION_LABELS[src.type]} copy`,
  };
  // Fresh ids for nested options so branches/answers don't collide.
  const cfg = copy.config as { options?: { id: string }[] };
  if (cfg.options) cfg.options = cfg.options.map((o) => ({ ...o, id: newId() }));
  st.change((d) => ({ ...d, interactions: [...d.interactions, copy] }));
  st.select(copy.id);
}

export function deleteInteraction(id: string) {
  const st = useEditor.getState();
  st.change((d) => ({
    ...d,
    interactions: d.interactions.filter((i) => i.id !== id),
    edges: d.edges.filter((e) => e.fromInteractionId !== id),
  }));
  st.select(null);
}

function General({ item }: { item: Interaction }) {
  const update = useEditor((s) => s.updateInteraction);
  const scenes = useEditor((s) => s.doc.scenes);
  const duration = useEditor((s) => s.duration);
  const set = (patch: Partial<Interaction>) =>
    update(item.id, patch, `general:${item.id}:${Object.keys(patch).join(',')}`);
  return (
    <div className="flex flex-col gap-3">
      <TextField
        label="Name"
        value={item.title}
        onChange={(title) => set({ title })}
        hint="Shown in the timeline and reports."
      />
      <Row>
        <NumberField
          label="Start"
          suffix="s"
          step={0.1}
          min={0}
          max={duration || undefined}
          value={item.startTime}
          onChange={(startTime) => set({ startTime, endTime: Math.max(item.endTime, startTime) })}
        />
        <NumberField
          label="End"
          suffix="s"
          step={0.1}
          min={item.startTime}
          max={duration || undefined}
          value={item.endTime}
          onChange={(endTime) => set({ endTime: Math.max(endTime, item.startTime) })}
        />
      </Row>
      <Toggle
        label="Pause video when shown"
        checked={item.pauseVideo}
        onChange={(pauseVideo) => set({ pauseVideo })}
        hint={isBlocking(item.type) ? 'Recommended for questions and forms.' : undefined}
      />
      {scenes.length > 0 && (
        <SelectField
          label="Scene"
          value={item.sceneId ?? ''}
          options={[
            { value: '', label: 'Any scene' },
            ...scenes.map((s) => ({ value: s.id, label: s.name })),
          ]}
          onChange={(v) => set({ sceneId: v || null })}
        />
      )}
      <Section title="Position (% of frame)">
        <Row>
          <NumberField
            label="X"
            step={0.5}
            min={-50}
            max={150}
            value={item.x}
            onChange={(x) => set({ x })}
          />
          <NumberField
            label="Y"
            step={0.5}
            min={-50}
            max={150}
            value={item.y}
            onChange={(y) => set({ y })}
          />
          <NumberField
            label="Width"
            step={0.5}
            min={0}
            max={100}
            value={item.width}
            onChange={(width) => set({ width })}
          />
          <NumberField
            label="Height"
            step={0.5}
            min={0}
            max={100}
            value={item.height}
            onChange={(height) => set({ height })}
          />
        </Row>
        <NumberField
          label="Layer"
          min={0}
          max={1000}
          value={item.zIndex}
          onChange={(zIndex) => set({ zIndex })}
        />
      </Section>
    </div>
  );
}

function Style({ item }: { item: Interaction }) {
  const update = useEditor((s) => s.updateInteraction);
  const st = item.style ?? {};
  const set = (patch: Partial<InteractionStyle>) =>
    update(
      item.id,
      (i) => ({ ...i, style: { ...i.style, ...patch } }),
      `style:${item.id}:${Object.keys(patch).join(',')}`,
    );
  const anim = st.animation ?? { enter: 'fade', exit: 'fade', durationMs: 250 };
  return (
    <div className="flex flex-col gap-3">
      <Row>
        <ColorField
          label="Background"
          value={st.background}
          onChange={(background) => set({ background })}
        />
        <ColorField label="Text" value={st.color} onChange={(color) => set({ color })} />
        <ColorField
          label="Border"
          value={st.borderColor}
          onChange={(borderColor) => set({ borderColor })}
        />
        <NumberField
          label="Border width"
          min={0}
          max={20}
          value={st.borderWidth ?? 0}
          onChange={(borderWidth) => set({ borderWidth })}
        />
        <NumberField
          label="Corner radius"
          min={0}
          max={200}
          value={st.radius ?? 8}
          onChange={(radius) => set({ radius })}
        />
        <NumberField
          label="Font size"
          min={8}
          max={96}
          value={st.fontSize ?? 16}
          onChange={(fontSize) => set({ fontSize })}
        />
        <SelectField
          label="Weight"
          value={st.fontWeight ?? '500'}
          options={['400', '500', '600', '700'].map((v) => ({ value: v as '400', label: v }))}
          onChange={(fontWeight) => set({ fontWeight })}
        />
        <NumberField
          label="Opacity"
          step={0.05}
          min={0}
          max={1}
          value={st.opacity ?? 1}
          onChange={(opacity) => set({ opacity })}
        />
      </Row>
      <Toggle label="Drop shadow" checked={!!st.shadow} onChange={(shadow) => set({ shadow })} />
      <Section title="Animation">
        <Row>
          <SelectField
            label="Enter"
            value={anim.enter}
            options={ANIMS.map((a) => ({ value: a, label: a }))}
            onChange={(enter) => set({ animation: { ...anim, enter } })}
          />
          <SelectField
            label="Exit"
            value={anim.exit}
            options={ANIMS.map((a) => ({ value: a, label: a }))}
            onChange={(exit) => set({ animation: { ...anim, exit } })}
          />
        </Row>
        <NumberField
          label="Duration"
          suffix="ms"
          step={50}
          min={0}
          max={3000}
          value={anim.durationMs}
          onChange={(durationMs) => set({ animation: { ...anim, durationMs } })}
        />
        <p className="text-[11px] text-muted-foreground">
          Animations are skipped for viewers who prefer reduced motion.
        </p>
      </Section>
    </div>
  );
}

function Logic({ item }: { item: Interaction }) {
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

const TABS = ['Content', 'General', 'Style', 'Logic'] as const;

export function Inspector() {
  const item = useEditor((s) => s.doc.interactions.find((i) => i.id === s.selectedId));
  const [tab, setTab] = useState<(typeof TABS)[number]>('Content');
  if (!item)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        Select an element on the video or timeline to edit it, or add one from the palette.
      </p>
    );
  return (
    <div className="flex h-full flex-col" aria-label="Element inspector">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">
            {item.title || INTERACTION_LABELS[item.type]}
          </p>
          <p className="text-[11px] text-muted-foreground">{INTERACTION_LABELS[item.type]}</p>
        </div>
        <div className="flex gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Duplicate element"
            onClick={() => duplicateInteraction(item.id)}
          >
            <Copy className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Delete element"
            onClick={() => deleteInteraction(item.id)}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div
        role="tablist"
        aria-label="Inspector sections"
        className="flex border-b border-border px-2"
      >
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={cn(
              'px-2.5 py-2 text-xs font-medium',
              tab === t
                ? 'border-b-2 border-primary text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        aria-label={tab}
        className="flex flex-1 flex-col gap-3 overflow-y-auto p-3"
      >
        {tab === 'Content' && <ConfigEditor item={item} />}
        {tab === 'General' && <General item={item} />}
        {tab === 'Style' && <Style item={item} />}
        {tab === 'Logic' && <Logic item={item} />}
      </div>
    </div>
  );
}
