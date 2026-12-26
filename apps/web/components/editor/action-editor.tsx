'use client';

import { useEffect, useId, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  CLICK_ACTION_HINTS,
  CLICK_ACTION_LABELS,
  type ClickAction,
  type ClickActionType,
  type MenuItemAction,
} from '@clickthrough/shared';
import { api } from '@/lib/api';
import type { Page, Video } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { NumberField, Row, SelectField, TextArea, TextField, Toggle } from './fields';
import { newId, NO_VARIABLES, useEditor } from './store';

type Offered = Exclude<ClickActionType, 'webhook'>;

/** The click-action picker, grouped. Together the groups list every action once. */
const GROUPS: { label: string; types: Offered[] }[] = [
  { label: 'Playback', types: ['continue', 'pause', 'jump', 'scene', 'switch_video', 'back'] },
  {
    label: 'Show something',
    types: ['modal', 'image', 'article', 'card', 'panel', 'menu', 'tip', 'frame', 'clip'],
  },
  { label: 'Links and contact', types: ['link', 'download', 'email', 'call', 'share', 'copy'] },
  { label: 'Engage', types: ['feedback', 'ask_ai', 'genie', 'certificate', 'language', 'api'] },
  { label: 'Other', types: ['none'] },
];

/** What a menu entry can do (mirrors the shared menu item schema). */
const MENU_TYPES: MenuItemAction['type'][] = [
  'continue',
  'link',
  'jump',
  'scene',
  'modal',
  'download',
  'email',
  'call',
  'copy',
  'share',
  'genie',
];

const LANGUAGES = [
  ['en', 'English'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['pt', 'Portuguese'],
  ['it', 'Italian'],
  ['nl', 'Dutch'],
  ['pl', 'Polish'],
  ['sv', 'Swedish'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
  ['ar', 'Arabic'],
  ['hi', 'Hindi'],
] as const;

const sel =
  'h-8 w-full rounded-md border border-border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Videos of this workspace, for "Switch to another video" (fetched once per page). */
let videoCache: Promise<Video[]> | null = null;
function useVideos(): Video[] | null {
  const [videos, setVideos] = useState<Video[] | null>(null);
  useEffect(() => {
    let live = true;
    videoCache ??= api<Page<Video>>('/v1/videos?limit=100')
      .then((r) => r.data)
      .catch(() => {
        videoCache = null;
        return [];
      });
    void videoCache.then((v) => live && setVideos(v));
    return () => {
      live = false;
    };
  }, []);
  return videos;
}

function defaultAction(
  type: ClickActionType,
  ctx: { time: number; sceneId: string; videoId: string },
): ClickAction {
  switch (type) {
    case 'continue':
    case 'pause':
    case 'genie':
    case 'certificate':
    case 'share':
    case 'back':
    case 'none':
      return { type };
    case 'link':
      return { type, url: 'https://', newTab: true };
    case 'jump':
      return { type, time: Math.round(ctx.time * 10) / 10 };
    case 'scene':
      return { type, sceneId: ctx.sceneId };
    case 'modal':
      return { type, title: 'More info', body: '' };
    case 'image':
      return { type, url: 'https://', alt: '' };
    case 'article':
      return { type, title: 'Read more', body: '' };
    case 'download':
      return { type, url: 'https://' };
    case 'switch_video':
      return { type, videoId: ctx.videoId, time: 0 };
    case 'menu':
      return {
        type,
        title: 'Choose an option',
        items: [{ id: newId(), label: 'Keep watching', action: { type: 'continue' } }],
      };
    case 'panel':
    case 'card':
      return { type, title: 'More info', body: '' };
    case 'clip':
      return { type, kind: 'video', url: 'https://' };
    case 'frame':
      return { type, url: 'https://' };
    case 'email':
      return { type, to: '' };
    case 'call':
      return { type, phone: '' };
    case 'feedback':
      return { type, prompt: 'What did you think?' };
    case 'ask_ai':
      return { type, prompt: '' };
    case 'copy':
      return { type, text: '' };
    case 'language':
      return { type, lang: 'es' };
    case 'api':
      return { type, method: 'GET', url: 'https://', save: [] };
    case 'tip':
      return { type, text: '' };
    case 'webhook':
      return { type, event: 'button.clicked' };
  }
}

/** Optional text: an empty field removes the key instead of saving ''. */
const opt = (v: string) => (v.trim() ? v : undefined);

export function ActionEditor({
  value,
  onChange,
  label = 'Click action',
  types,
}: {
  value: ClickAction;
  onChange: (a: ClickAction) => void;
  label?: string;
  /** Limit the picker (menu entries can't open menus or call APIs). */
  types?: readonly ClickActionType[];
}) {
  const id = useId();
  const scenes = useEditor((s) => s.doc.scenes);
  const time = useEditor((s) => s.time);
  const videoId = useEditor((s) => s.videoId);
  const groups = GROUPS.map((g) => ({
    ...g,
    types: g.types.filter((t) => !types || types.includes(t)),
  })).filter((g) => g.types.length);
  const switchType = (type: ClickActionType) =>
    onChange(defaultAction(type, { time, sceneId: scenes[0]?.id ?? '', videoId }));
  const hint = value.type === 'webhook' ? null : CLICK_ACTION_HINTS[value.type];

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-xs font-medium">
          {label}
        </label>
        <select
          id={id}
          className={sel}
          value={value.type}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => switchType(e.target.value as ClickActionType)}
        >
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.types.map((t) => (
                <option key={t} value={t}>
                  {CLICK_ACTION_LABELS[t]}
                </option>
              ))}
            </optgroup>
          ))}
          {value.type === 'webhook' && (
            <option value="webhook">Send to webhooks (older setting)</option>
          )}
        </select>
        {hint && (
          <span id={`${id}-hint`} className="text-[11px] text-muted-foreground">
            {hint}
          </span>
        )}
      </div>
      <ActionFields value={value} onChange={onChange} />
    </div>
  );
}

function ActionFields({
  value,
  onChange,
}: {
  value: ClickAction;
  onChange: (a: ClickAction) => void;
}) {
  const scenes = useEditor((s) => s.doc.scenes);
  switch (value.type) {
    case 'link':
      return (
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
      );
    case 'jump':
      return (
        <NumberField
          label="Time"
          suffix="s"
          step={0.1}
          min={0}
          value={value.time}
          onChange={(t) => onChange({ ...value, time: t })}
        />
      );
    case 'scene':
      return scenes.length ? (
        <SelectField
          label="Scene"
          value={value.sceneId}
          options={scenes.map((s) => ({ value: s.id, label: s.name }))}
          onChange={(sceneId) => onChange({ ...value, sceneId })}
        />
      ) : (
        <p className="text-xs text-muted-foreground">Create scenes in the Branching tab first.</p>
      );
    case 'download':
      return (
        <>
          <TextField
            label="File URL"
            value={value.url}
            onChange={(url) => onChange({ ...value, url })}
          />
          <TextField
            label="File name"
            value={value.filename ?? ''}
            onChange={(filename) => onChange({ ...value, filename: opt(filename) })}
          />
        </>
      );
    case 'modal':
      return (
        <>
          <TextField
            label="Title"
            value={value.title}
            onChange={(title) => onChange({ ...value, title })}
          />
          <TextArea
            label="Message"
            value={value.body}
            onChange={(body) => onChange({ ...value, body })}
          />
        </>
      );
    case 'image':
      return (
        <>
          <TextField
            label="Image URL"
            value={value.url}
            onChange={(url) => onChange({ ...value, url })}
          />
          <TextField
            label="Description (alt text)"
            value={value.alt}
            onChange={(alt) => onChange({ ...value, alt })}
            hint="Read to viewers who can't see the image."
          />
          <TextField
            label="Caption"
            value={value.caption ?? ''}
            onChange={(caption) => onChange({ ...value, caption: opt(caption) })}
          />
        </>
      );
    case 'article':
    case 'panel':
    case 'card':
      return (
        <>
          <TextField
            label="Title"
            value={value.title}
            onChange={(title) => onChange({ ...value, title })}
          />
          <TextArea
            label="Text"
            rows={value.type === 'article' ? 6 : 3}
            value={value.body}
            onChange={(body) => onChange({ ...value, body })}
          />
          {value.type !== 'panel' && (
            <TextField
              label="Image URL (optional)"
              value={value.imageUrl ?? ''}
              onChange={(imageUrl) =>
                onChange({ ...value, imageUrl: opt(imageUrl) } as ClickAction)
              }
            />
          )}
          <Row>
            <TextField
              label="Link URL (optional)"
              value={value.linkUrl ?? ''}
              onChange={(linkUrl) => onChange({ ...value, linkUrl: opt(linkUrl) })}
            />
            <TextField
              label="Link text"
              value={value.linkLabel ?? ''}
              placeholder="Open link"
              onChange={(linkLabel) => onChange({ ...value, linkLabel: opt(linkLabel) })}
            />
          </Row>
        </>
      );
    case 'switch_video':
      return <SwitchVideoFields value={value} onChange={onChange} />;
    case 'menu':
      return <MenuFields value={value} onChange={onChange} />;
    case 'clip':
      return (
        <>
          <SelectField
            label="Clip type"
            value={value.kind}
            options={[
              { value: 'video', label: 'Video' },
              { value: 'audio', label: 'Audio' },
            ]}
            onChange={(kind) => onChange({ ...value, kind })}
          />
          <TextField
            label="Clip URL"
            value={value.url}
            onChange={(url) => onChange({ ...value, url })}
            hint="A direct link to an MP4, WebM, MP3 or similar file."
          />
        </>
      );
    case 'frame':
      return (
        <>
          <TextField
            label="Page URL"
            value={value.url}
            onChange={(url) => onChange({ ...value, url })}
            hint="Must start with https://"
          />
          <TextField
            label="Window title"
            value={value.title ?? ''}
            onChange={(title) => onChange({ ...value, title: opt(title) })}
          />
        </>
      );
    case 'email':
      return (
        <>
          <TextField
            label="To"
            type="email"
            value={value.to}
            onChange={(to) => onChange({ ...value, to })}
          />
          <TextField
            label="Subject"
            value={value.subject ?? ''}
            onChange={(subject) => onChange({ ...value, subject: opt(subject) })}
          />
          <TextArea
            label="Message"
            value={value.body ?? ''}
            onChange={(body) => onChange({ ...value, body: opt(body) })}
          />
        </>
      );
    case 'call':
      return (
        <TextField
          label="Phone number"
          type="tel"
          value={value.phone}
          placeholder="+1 555 010 0000"
          onChange={(phone) => onChange({ ...value, phone })}
        />
      );
    case 'feedback':
      return (
        <>
          <TextField
            label="Question"
            value={value.prompt}
            onChange={(prompt) => onChange({ ...value, prompt })}
          />
          <TextField
            label="Placeholder"
            value={value.placeholder ?? ''}
            onChange={(placeholder) => onChange({ ...value, placeholder: opt(placeholder) })}
          />
        </>
      );
    case 'ask_ai':
      return (
        <TextField
          label="Question to ask"
          value={value.prompt}
          onChange={(prompt) => onChange({ ...value, prompt })}
          hint="Needs the assistant: a transcript and the AI features of your plan."
        />
      );
    case 'genie':
      return (
        <p className="text-[11px] text-muted-foreground">
          Needs a transcript and the AI features of your plan.
        </p>
      );
    case 'copy':
      return (
        <TextArea
          label="Text to copy"
          value={value.text}
          onChange={(text) => onChange({ ...value, text })}
        />
      );
    case 'tip':
      return (
        <TextArea
          label="Tip"
          rows={2}
          value={value.text}
          onChange={(text) => onChange({ ...value, text })}
        />
      );
    case 'language':
      return (
        <SelectField
          label="Language"
          value={value.lang}
          options={[
            ...(LANGUAGES.some(([c]) => c === value.lang)
              ? []
              : [{ value: value.lang, label: value.lang }]),
            ...LANGUAGES.map(([c, name]) => ({ value: c as string, label: name })),
          ]}
          onChange={(lang) => onChange({ ...value, lang })}
        />
      );
    case 'certificate':
      return (
        <p className="text-[11px] text-muted-foreground">
          Uses the certificate design in Settings. A passing score, if set, still applies.
        </p>
      );
    case 'api':
      return <ApiFields value={value} onChange={onChange} />;
    case 'webhook':
      return (
        <p className="text-[11px] text-muted-foreground">
          Clicks are sent to your webhooks as button.clicked events. New buttons use “Send to
          webhooks” under Integrations instead.
        </p>
      );
    default:
      return null;
  }
}

function SwitchVideoFields({
  value,
  onChange,
}: {
  value: Extract<ClickAction, { type: 'switch_video' }>;
  onChange: (a: ClickAction) => void;
}) {
  const videos = useVideos();
  const current = useEditor((s) => s.videoId);
  const options = (videos ?? []).map((v) => ({
    value: v.id,
    label: `${v.title}${v.id === current ? ' (this video)' : ''}${v.published ? '' : ' — not published'}`,
  }));
  if (!options.some((o) => o.value === value.videoId))
    options.unshift({ value: value.videoId, label: videos ? 'Unknown video' : 'Loading…' });
  const target = videos?.find((v) => v.id === value.videoId);
  return (
    <>
      <SelectField
        label="Video"
        value={value.videoId}
        options={options}
        onChange={(videoId) => onChange({ ...value, videoId })}
      />
      {target && !target.published && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400">
          Publish that video too, or viewers will see a “could not be found” message.
        </p>
      )}
      <NumberField
        label="Start at"
        suffix="s"
        step={0.1}
        min={0}
        value={value.time}
        onChange={(t) => onChange({ ...value, time: t })}
      />
    </>
  );
}

function MenuFields({
  value,
  onChange,
}: {
  value: Extract<ClickAction, { type: 'menu' }>;
  onChange: (a: ClickAction) => void;
}) {
  const setItem = (i: number, patch: Partial<(typeof value.items)[number]>) =>
    onChange({
      ...value,
      items: value.items.map((it, j) => (j === i ? { ...it, ...patch } : it)),
    });
  return (
    <>
      <TextField
        label="Menu title"
        value={value.title}
        onChange={(title) => onChange({ ...value, title })}
      />
      <ol className="flex flex-col gap-2">
        {value.items.map((item, i) => (
          <li key={item.id} className="flex flex-col gap-2 rounded-md border border-border p-2">
            <div className="flex items-end gap-1">
              <div className="flex-1">
                <TextField
                  label={`Choice ${i + 1}`}
                  value={item.label}
                  onChange={(label) => setItem(i, { label })}
                />
              </div>
              <button
                type="button"
                aria-label={`Remove choice ${i + 1}`}
                disabled={value.items.length <= 1}
                className="mb-1 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                onClick={() => onChange({ ...value, items: value.items.filter((_, j) => j !== i) })}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <ActionEditor
              label={`Choice ${i + 1} action`}
              types={MENU_TYPES}
              value={item.action}
              onChange={(action) => setItem(i, { action: action as MenuItemAction })}
            />
          </li>
        ))}
      </ol>
      {value.items.length < 12 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            onChange({
              ...value,
              items: [
                ...value.items,
                {
                  id: newId(),
                  label: `Choice ${value.items.length + 1}`,
                  action: { type: 'continue' },
                },
              ],
            })
          }
        >
          <Plus className="mr-1 h-3.5 w-3.5" /> Add choice
        </Button>
      )}
    </>
  );
}

function ApiFields({
  value,
  onChange,
}: {
  value: Extract<ClickAction, { type: 'api' }>;
  onChange: (a: ClickAction) => void;
}) {
  const variables = useEditor((s) => s.doc.settings.variables) ?? NO_VARIABLES;
  const setSave = (i: number, patch: Partial<(typeof value.save)[number]>) =>
    onChange({
      ...value,
      save: value.save.map((s, j) => (j === i ? { ...s, ...patch } : s)),
    });
  return (
    <>
      <SelectField
        label="Method"
        value={value.method}
        options={[
          { value: 'GET', label: 'GET' },
          { value: 'POST', label: 'POST' },
        ]}
        onChange={(method) => onChange({ ...value, method })}
      />
      <TextField
        label="Request URL"
        value={value.url}
        onChange={(url) => onChange({ ...value, url })}
        hint="Use {{var.name}} after the host to send variable values."
      />
      {value.method === 'POST' && (
        <TextArea
          label="JSON body"
          mono
          rows={4}
          value={value.body ?? ''}
          onChange={(body) => onChange({ ...value, body: opt(body) })}
          hint='Example: {"email": "{{var.email}}"}'
        />
      )}
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium">Save from the reply</span>
        {value.save.map((s, i) => (
          <div key={i} className="flex items-end gap-1">
            <div className="flex-1">
              <TextField
                label={`Field ${i + 1}`}
                value={s.path}
                placeholder="data.plan"
                onChange={(path) => setSave(i, { path })}
              />
            </div>
            <div className="flex-1">
              <SelectField
                label="Into variable"
                value={s.variable}
                options={[
                  ...(variables.some((v) => v.name === s.variable)
                    ? []
                    : [{ value: s.variable, label: s.variable || 'Choose…' }]),
                  ...variables.map((v) => ({ value: v.name, label: v.name })),
                ]}
                onChange={(variable) => setSave(i, { variable })}
              />
            </div>
            <button
              type="button"
              aria-label={`Remove field ${i + 1}`}
              className="mb-1 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => onChange({ ...value, save: value.save.filter((_, j) => j !== i) })}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        {value.save.length < 10 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!variables.length}
            onClick={() =>
              onChange({
                ...value,
                save: [...value.save, { path: '', variable: variables[0]?.name ?? '' }],
              })
            }
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> Save a field
          </Button>
        )}
        <span className="text-[11px] text-muted-foreground">
          {variables.length
            ? 'Our server makes the call; viewers never see the URL or body.'
            : 'Create a variable in the Variables section first.'}
        </span>
      </div>
    </>
  );
}
