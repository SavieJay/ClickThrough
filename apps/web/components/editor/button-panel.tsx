'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus, Trash2 } from 'lucide-react';
import {
  CLICK_ACTION_LABELS,
  type ELEMENT_FONTS,
  EMPHASIS_EFFECTS,
  INTERACTION_LABELS,
  type Condition,
  type Interaction,
  type InteractionConfig,
  type InteractionStyle,
  type Leaf,
  type VariableAssignment,
} from '@clickthrough/shared';
import { api } from '@/lib/api';
import { formatTimecode } from '@/lib/timecode';
import { Button, buttonVariants } from '@/components/ui/button';
import { ActionEditor } from './action-editor';
import {
  ColorField,
  Disclosure,
  NumberField,
  Row,
  SelectField,
  TextField,
  TimeField,
  Toggle,
} from './fields';
import { LogicEditor } from './logic-editor';
import { ConditionEditor } from './rule-builder';
import { NO_VARIABLES, useEditor } from './store';

type ButtonItem = Interaction<'button'>;
type Cfg = InteractionConfig<'button'>;

const SECTIONS = [
  'timing',
  'content',
  'style',
  'settings',
  'variables',
  'logic',
  'integrations',
] as const;
type SectionId = (typeof SECTIONS)[number];
const OPEN_KEY = 'ct:button-panel:open';

/** Which sections are open, remembered across buttons and visits. */
function useOpenSections() {
  const [open, setOpen] = useState<Set<SectionId>>(() => new Set(['timing', 'content']));
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(OPEN_KEY) ?? 'null') as unknown;
      if (Array.isArray(saved))
        setOpen(new Set(saved.filter((s): s is SectionId => SECTIONS.includes(s))));
    } catch {
      // ignore unreadable state
    }
  }, []);
  const toggle = (id: SectionId) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
      } catch {
        // storage unavailable
      }
      return next;
    });
  return { open, toggle };
}

const FONT_LABELS: Record<keyof typeof ELEMENT_FONTS, string> = {
  video: 'Video font (default)',
  sans: 'Sans serif',
  serif: 'Serif',
  mono: 'Monospace',
  rounded: 'Rounded',
  condensed: 'Condensed',
  arial: 'Arial',
  verdana: 'Verdana',
  trebuchet: 'Trebuchet',
  georgia: 'Georgia',
  times: 'Times',
  courier: 'Courier',
};
const EFFECT_LABELS: Record<(typeof EMPHASIS_EFFECTS)[number], string> = {
  none: 'None',
  pulse: 'Pulse',
  glow: 'Glow',
  jelly: 'Jelly',
  bounce: 'Bounce',
  swing: 'Swing',
  flip: 'Flip',
  wave: 'Wave',
  wobble: 'Wobble',
  flash: 'Flash',
  grow: 'Grow',
};
type Transition = 'none' | 'fade' | 'zoom' | 'slide' | 'bounce' | 'rotate';
type Direction = 'up' | 'down' | 'left' | 'right';

/** The Button edit panel: every setting of a button, in collapsible sections. */
export function ButtonPanel({ item }: { item: ButtonItem }) {
  const update = useEditor((s) => s.updateInteraction);
  const { open, toggle } = useOpenSections();
  const setItem = (patch: Partial<ButtonItem>, key: string) =>
    update(item.id, patch as Partial<Interaction>, `button:${item.id}:${key}`);
  const setCfg = (patch: Partial<Cfg>) =>
    update(
      item.id,
      (i) => ({ ...i, config: { ...(i.config as Cfg), ...patch } as never }),
      `config:${item.id}:${Object.keys(patch).join(',')}`,
    );
  const setStyle = (patch: Partial<InteractionStyle>) =>
    update(
      item.id,
      (i) => {
        const style = { ...i.style, ...patch } as Record<string, unknown>;
        for (const k of Object.keys(patch)) if (style[k] === undefined) delete style[k];
        return { ...i, style: style as InteractionStyle };
      },
      `style:${item.id}:${Object.keys(patch).join(',')}`,
    );
  const c = item.config;
  const section = (id: SectionId, title: string, summary: string, body: React.ReactNode) => (
    <Disclosure title={title} open={open.has(id)} onToggle={() => toggle(id)} summary={summary}>
      {body}
    </Disclosure>
  );
  const settingsOn = [
    c.spotlight && 'Spotlight',
    c.captureLead && 'Lead',
    c.afterClick !== 'none' && 'After click',
    c.tooltip && 'Tooltip',
    c.devices !== 'all' && (c.devices === 'mobile' ? 'Mobile' : 'Desktop'),
    c.marker && 'Marker',
  ].filter(Boolean);
  const integrationsOn = [
    c.integrations?.hubspot && 'HubSpot',
    c.integrations?.webhooks && 'Webhooks',
  ].filter(Boolean);

  return (
    <div className="flex flex-col">
      {section(
        'timing',
        'Timing',
        `${formatTimecode(item.startTime)} – ${formatTimecode(item.endTime)}`,
        <TimingSection item={item} setItem={setItem} setCfg={setCfg} />,
      )}
      {section(
        'content',
        'Content & behaviour',
        CLICK_ACTION_LABELS[c.action.type as keyof typeof CLICK_ACTION_LABELS] ?? 'Webhook',
        <>
          <TextField
            label="Button text"
            value={c.label}
            onChange={(label) => setCfg({ label })}
            hint="Merge tags work here, e.g. {{viewer.first_name | there}} or {{var.points}}."
          />
          <ActionEditor value={c.action} onChange={(action) => setCfg({ action })} />
        </>,
      )}
      {section(
        'style',
        'Style',
        FONT_LABELS[(item.style.fontFamily ?? 'video') as keyof typeof ELEMENT_FONTS] ?? 'Custom',
        <StyleSection item={item} setItem={setItem} setStyle={setStyle} />,
      )}
      {section(
        'settings',
        'Settings',
        settingsOn.join(', ') || 'Defaults',
        <SettingsSection item={item} setItem={setItem} setCfg={setCfg} />,
      )}
      {section(
        'variables',
        'Variables',
        c.variables.length
          ? `${c.variables.length} change${c.variables.length > 1 ? 's' : ''}`
          : 'None',
        <VariablesSection item={item} setCfg={setCfg} />,
      )}
      {section(
        'logic',
        'Conditional logic',
        item.conditions ? 'On' : 'Off',
        <LogicSection item={item} />,
      )}
      {section(
        'integrations',
        'Integrations',
        integrationsOn.join(', ') || 'Off',
        <IntegrationsSection item={item} setCfg={setCfg} />,
      )}
    </div>
  );
}

function TimingSection({
  item,
  setItem,
  setCfg,
}: {
  item: ButtonItem;
  setItem: (p: Partial<ButtonItem>, key: string) => void;
  setCfg: (p: Partial<Cfg>) => void;
}) {
  const duration = useEditor((s) => s.duration);
  const time = useEditor((s) => s.time);
  const scenes = useEditor((s) => s.doc.scenes);
  const pause = item.pauseVideo ? 'show' : item.config.pauseAtEnd ? 'hide' : 'none';
  const max = duration || undefined;
  return (
    <>
      <Row>
        <TimeField
          label="Show at"
          value={item.startTime}
          playhead={time}
          max={max}
          onChange={(startTime) =>
            setItem({ startTime, endTime: Math.max(item.endTime, startTime) }, 'time')
          }
        />
        <TimeField
          label="Hide at"
          value={item.endTime}
          playhead={time}
          min={item.startTime}
          max={max}
          onChange={(endTime) => setItem({ endTime }, 'time')}
        />
      </Row>
      <SelectField
        label="Pause"
        value={pause}
        options={[
          { value: 'none', label: 'Don’t pause' },
          { value: 'show', label: 'At show time' },
          { value: 'hide', label: 'At hide time (waits for a click)' },
        ]}
        onChange={(v) => {
          setItem({ pauseVideo: v === 'show' }, 'pause');
          setCfg({ pauseAtEnd: v === 'hide' });
        }}
      />
      <p className="-mt-1 text-[11px] text-muted-foreground">
        {pause === 'show'
          ? 'The video pauses when the button appears; Play or a click continues.'
          : pause === 'hide'
            ? 'The button stays up and the video waits until the viewer clicks it.'
            : 'The video keeps playing while the button is on screen.'}
      </p>
      {scenes.length > 0 && (
        <SelectField
          label="Scene"
          value={item.sceneId ?? ''}
          options={[
            { value: '', label: 'Any scene' },
            ...scenes.map((s) => ({ value: s.id, label: s.name })),
          ]}
          onChange={(v) => setItem({ sceneId: v || null }, 'scene')}
        />
      )}
    </>
  );
}

function StyleSection({
  item,
  setItem,
  setStyle,
}: {
  item: ButtonItem;
  setItem: (p: Partial<ButtonItem>, key: string) => void;
  setStyle: (p: Partial<InteractionStyle>) => void;
}) {
  const all = useEditor((s) => s.doc.interactions);
  const others = all.filter((i) => i.id !== item.id);
  const [matchId, setMatchId] = useState('');
  const st = item.style ?? {};
  const anim = st.animation ?? { enter: 'fade' as const, exit: 'fade' as const, durationMs: 250 };
  const enter = anim.enter;
  const transition: Transition = enter.startsWith('slide-') ? 'slide' : (enter as Transition);
  const direction: Direction = enter.startsWith('slide-') ? (enter.slice(6) as Direction) : 'up';
  const setEnter = (t: Transition, d: Direction = direction) =>
    setStyle({
      animation: { ...anim, enter: t === 'slide' ? (`slide-${d}` as const) : t },
    });
  const match = others.find((o) => o.id === matchId);
  return (
    <>
      <Row>
        <SelectField
          label="Font"
          value={(st.fontFamily ?? 'video') as keyof typeof ELEMENT_FONTS}
          options={(Object.keys(FONT_LABELS) as (keyof typeof ELEMENT_FONTS)[]).map((k) => ({
            value: k,
            label: FONT_LABELS[k],
          }))}
          onChange={(f) => setStyle({ fontFamily: f === 'video' ? undefined : f })}
        />
        <SelectField
          label="Weight"
          value={st.fontWeight ?? 'default'}
          options={[
            { value: 'default', label: 'Default' },
            { value: '400', label: 'Regular' },
            { value: '500', label: 'Medium' },
            { value: '600', label: 'Semibold' },
            { value: '700', label: 'Bold' },
          ]}
          onChange={(w) => setStyle({ fontWeight: w === 'default' ? undefined : (w as '400') })}
        />
        <NumberField
          label="Text size"
          suffix="px"
          min={8}
          max={96}
          value={st.fontSize ?? 15}
          onChange={(fontSize) => setStyle({ fontSize })}
        />
        <NumberField
          label="Corner radius"
          suffix="px"
          min={0}
          max={200}
          value={st.radius ?? 10}
          onChange={(radius) => setStyle({ radius })}
        />
        <ColorField
          label="Background"
          value={st.background}
          onChange={(background) => setStyle({ background: background || undefined })}
        />
        <ColorField
          label="Text colour"
          value={st.color}
          onChange={(color) => setStyle({ color: color || undefined })}
        />
      </Row>
      <Row>
        <SelectField
          label="Transition"
          value={transition}
          options={[
            { value: 'none', label: 'None' },
            { value: 'fade', label: 'Fade' },
            { value: 'zoom', label: 'Zoom' },
            { value: 'slide', label: 'Slide' },
            { value: 'bounce', label: 'Bounce' },
            { value: 'rotate', label: 'Rotate' },
          ]}
          onChange={(t) => setEnter(t)}
        />
        {transition === 'slide' ? (
          <SelectField
            label="Slide direction"
            value={direction}
            options={[
              { value: 'up', label: 'Up' },
              { value: 'down', label: 'Down' },
              { value: 'left', label: 'Left' },
              { value: 'right', label: 'Right' },
            ]}
            onChange={(d) => setEnter('slide', d)}
          />
        ) : (
          <NumberField
            label="Duration"
            suffix="ms"
            step={50}
            min={0}
            max={3000}
            value={anim.durationMs}
            onChange={(durationMs) => setStyle({ animation: { ...anim, durationMs } })}
          />
        )}
      </Row>
      <SelectField
        label="Animation"
        value={st.emphasis ?? 'none'}
        options={EMPHASIS_EFFECTS.map((e) => ({ value: e, label: EFFECT_LABELS[e] }))}
        onChange={(emphasis) => setStyle({ emphasis: emphasis === 'none' ? undefined : emphasis })}
      />
      <p className="-mt-1 text-[11px] text-muted-foreground">
        Loops while the button is on screen. Transitions and animations are skipped for viewers who
        prefer reduced motion.
      </p>
      <fieldset className="flex flex-col gap-2 border-t border-border pt-3">
        <legend className="pr-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Position (% of the frame)
        </legend>
        <Row>
          <NumberField
            label="Top"
            step={0.5}
            min={-50}
            max={150}
            value={item.y}
            onChange={(y) => setItem({ y }, 'pos')}
          />
          <NumberField
            label="Left"
            step={0.5}
            min={-50}
            max={150}
            value={item.x}
            onChange={(x) => setItem({ x }, 'pos')}
          />
          <NumberField
            label="Width"
            step={0.5}
            min={0}
            max={100}
            value={item.width}
            onChange={(width) => setItem({ width }, 'pos')}
          />
          <NumberField
            label="Height"
            step={0.5}
            min={0}
            max={100}
            value={item.height}
            onChange={(height) => setItem({ height }, 'pos')}
          />
        </Row>
        {others.length > 0 && (
          <div className="flex items-end gap-1">
            <div className="flex-1">
              <SelectField
                label="Match another element"
                value={matchId}
                options={[
                  { value: '', label: 'Choose an element…' },
                  ...others.map((o) => ({
                    value: o.id,
                    label: o.title || INTERACTION_LABELS[o.type],
                  })),
                ]}
                onChange={setMatchId}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!match}
              onClick={() =>
                match && setItem({ width: match.width, height: match.height }, 'match')
              }
            >
              Size
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!match}
              onClick={() => match && setItem({ x: match.x, y: match.y }, 'match')}
            >
              Position
            </Button>
          </div>
        )}
      </fieldset>
    </>
  );
}

function SettingsSection({
  item,
  setItem,
  setCfg,
}: {
  item: ButtonItem;
  setItem: (p: Partial<ButtonItem>, key: string) => void;
  setCfg: (p: Partial<Cfg>) => void;
}) {
  const c = item.config;
  return (
    <>
      <Toggle
        label="Spotlight"
        checked={c.spotlight}
        onChange={(spotlight) => setCfg({ spotlight })}
        hint="Dims the video behind the button while it is on screen."
      />
      <Toggle
        label="Capture lead"
        checked={c.captureLead}
        onChange={(captureLead) => setCfg({ captureLead })}
        hint="Asks for a name and email before the click action runs (skipped for viewers we already know)."
      />
      <SelectField
        label="After the click"
        value={c.afterClick}
        options={[
          { value: 'none', label: 'No change' },
          { value: 'hide', label: 'Hide the button' },
          { value: 'disable', label: 'Disable the button' },
          { value: 'recolor', label: 'Change colours' },
        ]}
        onChange={(afterClick) => setCfg({ afterClick })}
      />
      {c.afterClick === 'recolor' && (
        <Row>
          <ColorField
            label="Clicked background"
            value={c.clickedBackground}
            onChange={(v) => setCfg({ clickedBackground: v || undefined })}
          />
          <ColorField
            label="Clicked text"
            value={c.clickedColor}
            onChange={(v) => setCfg({ clickedColor: v || undefined })}
          />
        </Row>
      )}
      <TextField
        label="Label"
        value={item.title}
        onChange={(title) => setItem({ title: title || null }, 'title')}
        placeholder={c.label}
        hint="Internal name for reports, the timeline and integrations. Viewers don’t see it."
      />
      <TextField
        label="Tooltip"
        value={c.tooltip ?? ''}
        onChange={(tooltip) => setCfg({ tooltip: tooltip.trim() ? tooltip : undefined })}
        hint="Shown on hover and keyboard focus."
      />
      <SelectField
        label="Show on"
        value={c.devices}
        options={[
          { value: 'all', label: 'All devices' },
          { value: 'desktop', label: 'Desktop only' },
          { value: 'mobile', label: 'Mobile only' },
        ]}
        onChange={(devices) => setCfg({ devices })}
      />
      <Toggle
        label="Playbar marker"
        checked={c.marker}
        onChange={(marker) => setCfg({ marker })}
        hint="Marks the show time on the progress bar."
      />
    </>
  );
}

const NAME_RE = /^[a-z][a-z0-9_]{0,39}$/;

function VariablesSection({
  item,
  setCfg,
}: {
  item: ButtonItem;
  setCfg: (p: Partial<Cfg>) => void;
}) {
  const variables = useEditor((s) => s.doc.settings.variables) ?? NO_VARIABLES;
  const change = useEditor((s) => s.change);
  const [draft, setDraft] = useState<{ row: number; name: string } | null>(null);
  const list = item.config.variables;
  const setRow = (i: number, patch: Partial<VariableAssignment>) =>
    setCfg({ variables: list.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
  const createVariable = (row: number, raw: string) => {
    const name = raw.trim().toLowerCase();
    if (!NAME_RE.test(name)) return;
    if (!variables.some((v) => v.name === name))
      change(
        (d) => ({
          ...d,
          settings: {
            ...d.settings,
            variables: [...(d.settings.variables ?? []), { name, initial: '' }],
          },
        }),
        'variables:create',
      );
    setRow(row, { name });
    setDraft(null);
  };
  const draftValid = !!draft && NAME_RE.test(draft.name.trim().toLowerCase());

  return (
    <>
      <p className="text-[11px] text-muted-foreground">
        Change a variable when this button is clicked. Use it in text as {'{{var.name}}'} or in
        conditions.
      </p>
      {list.map((v, i) => (
        <div key={i} className="flex flex-col gap-2 rounded-md border border-border p-2">
          <div className="flex items-end gap-1">
            <div className="flex-1">
              <SelectField
                label="Variable"
                value={v.name}
                options={[
                  ...(variables.some((x) => x.name === v.name)
                    ? []
                    : [{ value: v.name, label: v.name ? `${v.name} (not declared)` : 'Choose…' }]),
                  ...variables.map((x) => ({ value: x.name, label: x.name })),
                  { value: '__new__', label: 'New variable…' },
                ]}
                onChange={(name) =>
                  name === '__new__' ? setDraft({ row: i, name: '' }) : setRow(i, { name })
                }
              />
            </div>
            <button
              type="button"
              aria-label={`Remove variable change ${i + 1}`}
              className="mb-1 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => setCfg({ variables: list.filter((_, j) => j !== i) })}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          {draft?.row === i && (
            <div className="flex items-end gap-1">
              <div className="flex-1">
                <TextField
                  label="New variable name"
                  value={draft.name}
                  placeholder="points"
                  onChange={(name) => setDraft({ row: i, name })}
                  hint="Lowercase letters, digits and _; starts with a letter."
                />
              </div>
              <Button
                type="button"
                size="sm"
                className="mb-5"
                disabled={!draftValid}
                onClick={() => createVariable(i, draft.name)}
              >
                Create
              </Button>
            </div>
          )}
          <SelectField
            label="Value"
            value={v.mode}
            options={[
              { value: 'set', label: 'Set to a value' },
              { value: 'copy', label: 'Copy another variable' },
              { value: 'add', label: 'Increment (+1)' },
            ]}
            onChange={(mode) =>
              setRow(i, {
                mode,
                value:
                  mode === 'add'
                    ? '1'
                    : mode === 'copy'
                      ? (variables.find((x) => x.name !== v.name)?.name ?? '')
                      : '',
              })
            }
          />
          {v.mode === 'set' && (
            <TextField
              label="New value"
              value={v.value}
              onChange={(value) => setRow(i, { value })}
              hint="Text or a number; merge tags work, e.g. {{viewer.email}}."
            />
          )}
          {v.mode === 'copy' && (
            <SelectField
              label="Copy from"
              value={v.value}
              options={[
                ...(variables.some((x) => x.name === v.value)
                  ? []
                  : [{ value: v.value, label: v.value || 'Choose…' }]),
                ...variables.map((x) => ({ value: x.name, label: x.name })),
              ]}
              onChange={(value) => setRow(i, { value })}
            />
          )}
        </div>
      ))}
      {list.length < 10 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setCfg({
              variables: [...list, { name: variables[0]?.name ?? '', mode: 'set', value: '' }],
            });
            if (!variables.length) setDraft({ row: list.length, name: '' });
          }}
        >
          <Plus className="mr-1 h-3.5 w-3.5" /> Change a variable
        </Button>
      )}
    </>
  );
}

/** "Show if" / "Hide if" over a condition, or the full logic editor for other setups. */
function LogicSection({ item }: { item: ButtonItem }) {
  const update = useEditor((s) => s.updateInteraction);
  const variables = useEditor((s) => s.doc.settings.variables) ?? NO_VARIABLES;
  const c = item.conditions;
  const set = (conditions: Interaction['conditions']) =>
    update(item.id, { conditions }, `logic:${item.id}`);
  const newLeaf = (): Leaf => ({
    fact: 'variable',
    name: variables[0]?.name ?? 'x',
    op: 'eq',
    value: '',
  });
  const simple =
    !c ||
    (c.then.type === 'show' && (!c.otherwise || c.otherwise.type === 'hide')) ||
    (c.then.type === 'hide' && c.otherwise?.type === 'show');
  const mode = c?.then.type === 'hide' ? 'hide' : 'show';
  const setMode = (m: 'show' | 'hide', when: Condition) =>
    set({
      when,
      then: { type: m },
      otherwise: { type: m === 'show' ? 'hide' : 'show' },
    });

  if (!simple) return <LogicEditor item={item} />;
  return (
    <>
      <Toggle
        label="Use a condition?"
        checked={!!c}
        onChange={(on) => (on ? setMode('show', { all: [newLeaf()] }) : set(null))}
        hint="Show or hide this button based on variables, answers, clicks or viewer details."
      />
      {c && (
        <>
          <SelectField
            label="Rule"
            value={mode}
            options={[
              { value: 'show', label: 'Show if' },
              { value: 'hide', label: 'Hide if' },
            ]}
            onChange={(m) => setMode(m, c.when)}
          />
          <ConditionEditor
            value={c.when}
            newLeaf={newLeaf}
            onChange={(when) => setMode(mode, when)}
          />
        </>
      )}
    </>
  );
}

interface Provider {
  id: string;
  name: string;
  status: 'available' | 'coming_soon';
  connection: { status: 'connected' | 'error'; active: boolean } | null;
}

function IntegrationsSection({
  item,
  setCfg,
}: {
  item: ButtonItem;
  setCfg: (p: Partial<Cfg>) => void;
}) {
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ integrations: Provider[] }>('/v1/integrations')
      .then((r) => live && setProviders(r.integrations))
      .catch(() => live && setDenied(true));
    return () => {
      live = false;
    };
  }, []);
  const integrations = item.config.integrations;
  const set = (patch: Partial<typeof integrations>) =>
    setCfg({ integrations: { ...integrations, ...patch } });
  const hubspot = providers?.find((p) => p.id === 'hubspot');
  const hubspotOn = !!hubspot?.connection?.active;
  const clickfunnels = providers?.find((p) => p.id === 'clickfunnels');

  return (
    <>
      <IntegrationRow
        name="HubSpot"
        connected={hubspotOn}
        loading={!providers && !denied}
        denied={denied}
        checked={integrations.hubspot}
        onChange={(hubspot) => set({ hubspot })}
        hint="Updates the viewer’s contact and adds a note for each click. Needs the viewer’s email: turn on Capture lead, or use a form or a personal link."
      />
      <IntegrationRow
        name="ClickFunnels"
        connected={false}
        unavailable={!clickfunnels || clickfunnels.status === 'coming_soon'}
        loading={!providers && !denied}
        denied={denied}
        checked={integrations.clickfunnels}
        onChange={(clickfunnels) => set({ clickfunnels })}
        hint="Not available yet. Until then, send clicks to ClickFunnels through webhooks or Zapier."
      />
      <Toggle
        label="Send to webhooks"
        checked={integrations.webhooks || item.config.action.type === 'webhook'}
        onChange={(webhooks) => set({ webhooks })}
        hint="Sends a button.clicked event to your webhooks and Zapier."
      />
      <Link
        href="/app/integrations/webhooks"
        className="text-xs text-primary underline-offset-2 hover:underline"
      >
        Manage webhooks
      </Link>
    </>
  );
}

function IntegrationRow(props: {
  name: string;
  connected: boolean;
  loading: boolean;
  denied: boolean;
  unavailable?: boolean;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint: string;
}) {
  if (props.connected)
    return (
      <Toggle
        label={`Send to ${props.name}`}
        checked={props.checked}
        onChange={props.onChange}
        hint={props.hint}
      />
    );
  return (
    <div className="flex items-start justify-between gap-2 rounded-md border border-border p-2">
      <div className="text-sm leading-tight">
        {props.name}
        <span className="block text-[11px] text-muted-foreground">
          {props.loading
            ? 'Checking connection…'
            : props.unavailable
              ? props.hint
              : props.denied
                ? 'Ask a workspace admin to connect it.'
                : 'Not connected.'}
        </span>
      </div>
      {props.unavailable ? (
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px]">Coming soon</span>
      ) : (
        !props.loading && (
          <Link
            href="/app/integrations"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            Connect
          </Link>
        )
      )}
    </div>
  );
}
