'use client';

import type { ClickAction } from '@clickthrough/shared';
import { useEditor } from './store';
import { NumberField, SelectField, TextArea, TextField, Toggle } from './fields';

const TYPES: { value: ClickAction['type']; label: string }[] = [
  { value: 'link', label: 'Open link' },
  { value: 'jump', label: 'Jump to time' },
  { value: 'scene', label: 'Go to scene (branch)' },
  { value: 'download', label: 'Download file' },
  { value: 'modal', label: 'Open modal' },
  { value: 'webhook', label: 'Trigger webhook' },
  { value: 'none', label: 'Track click only' },
];

export function ActionEditor({
  value,
  onChange,
}: {
  value: ClickAction;
  onChange: (a: ClickAction) => void;
}) {
  const scenes = useEditor((s) => s.doc.scenes);
  const time = useEditor((s) => s.time);
  const switchType = (type: ClickAction['type']) => {
    const defaults: Partial<Record<ClickAction['type'], ClickAction>> = {
      link: { type: 'link', url: 'https://', newTab: true },
      jump: { type: 'jump', time: Math.round(time) },
      scene: { type: 'scene', sceneId: scenes[0]?.id ?? '' },
      download: { type: 'download', url: 'https://' },
      modal: { type: 'modal', title: 'More info', body: '' },
      webhook: { type: 'webhook', event: 'button.clicked' },
      none: { type: 'none' },
    };
    onChange(defaults[type] ?? ({ type: 'none' } as ClickAction));
  };
  return (
    <div className="flex flex-col gap-2">
      <SelectField label="When clicked" value={value.type} options={TYPES} onChange={switchType} />
      {value.type === 'link' && (
        <>
          <TextField
            label="URL"
            value={value.url}
            onChange={(url) => onChange({ ...value, url })}
            hint="http(s), mailto: or tel:"
          />
          <Toggle
            label="Open in a new tab"
            checked={value.newTab}
            onChange={(newTab) => onChange({ ...value, newTab })}
          />
        </>
      )}
      {value.type === 'jump' && (
        <NumberField
          label="Time"
          suffix="s"
          step={0.1}
          min={0}
          value={value.time}
          onChange={(t) => onChange({ ...value, time: t })}
        />
      )}
      {value.type === 'scene' &&
        (scenes.length ? (
          <SelectField
            label="Scene"
            value={value.sceneId}
            options={scenes.map((s) => ({ value: s.id, label: s.name }))}
            onChange={(sceneId) => onChange({ ...value, sceneId })}
          />
        ) : (
          <p className="text-xs text-muted-foreground">Create scenes in the Branching tab first.</p>
        ))}
      {value.type === 'download' && (
        <>
          <TextField
            label="File URL"
            value={value.url}
            onChange={(url) => onChange({ ...value, url })}
          />
          <TextField
            label="File name"
            value={value.filename ?? ''}
            onChange={(filename) => onChange({ ...value, filename })}
          />
        </>
      )}
      {value.type === 'modal' && (
        <>
          <TextField
            label="Modal title"
            value={value.title}
            onChange={(title) => onChange({ ...value, title })}
          />
          <TextArea
            label="Modal text"
            value={value.body}
            onChange={(body) => onChange({ ...value, body })}
          />
        </>
      )}
      {value.type === 'webhook' && (
        <TextField
          label="Event name"
          value={value.event}
          onChange={(event) => onChange({ ...value, event })}
          hint="Sent to your webhooks as a button.clicked event."
        />
      )}
    </div>
  );
}
