'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { INTERACTION_LABELS, type VideoRule, type VideoSettings } from '@clickthrough/shared';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { formatDuration } from '@/lib/types';
import { NumberField, Row, Section, SelectField, TextArea, TextField, Toggle } from './fields';
import { ConditionEditor, RuleActionEditor } from './rule-builder';
import { newId, useEditor } from './store';

function useSettings() {
  const settings = useEditor((s) => s.doc.settings);
  const change = useEditor((s) => s.change);
  const set = (patch: Partial<VideoSettings>) =>
    change(
      (d) => ({ ...d, settings: { ...d.settings, ...patch } }),
      `settings:${Object.keys(patch).join(',')}`,
    );
  return [settings, set] as const;
}

function PasswordControl() {
  const s = useEditor((st) => st.doc.settings);
  const videoId = useEditor((st) => st.videoId);
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const save = async (password: string | null) => {
    setMsg(null);
    try {
      const r = await api<{ passwordProtected: boolean }>(`/v1/videos/${videoId}/password`, {
        method: 'PUT',
        body: { password },
      });
      // The server owns this flag; mirror it locally without creating an undo step.
      useEditor.setState((st) => ({
        doc: {
          ...st.doc,
          settings: { ...st.doc.settings, passwordProtected: r.passwordProtected },
        },
      }));
      setPw('');
      setMsg(r.passwordProtected ? 'Password set.' : 'Password removed.');
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Could not update the password');
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs">
        {s.passwordProtected
          ? 'This video is password protected.'
          : 'Anyone with the link can watch.'}
      </p>
      <div className="flex gap-1">
        <input
          type="password"
          aria-label="New video password"
          autoComplete="new-password"
          placeholder="New password"
          className="h-8 flex-1 rounded-md border border-border bg-background px-2 text-sm"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pw.length < 4}
          onClick={() => void save(pw)}
        >
          Set
        </Button>
        {s.passwordProtected && (
          <Button type="button" size="sm" variant="ghost" onClick={() => void save(null)}>
            Remove
          </Button>
        )}
      </div>
      {msg && (
        <p role="status" className="text-[11px] text-muted-foreground">
          {msg}
        </p>
      )}
    </div>
  );
}

function Chapters() {
  const [s, set] = useSettings();
  const time = useEditor((st) => st.time);
  const sorted = [...s.chapters].sort((a, b) => a.time - b.time);
  return (
    <div className="flex flex-col gap-1.5">
      {sorted.map((c, idx) => (
        <div key={idx} className="flex items-center gap-1">
          <input
            aria-label={`Chapter ${idx + 1} time in seconds`}
            type="number"
            min={0}
            step={0.1}
            className="h-7 w-16 rounded border border-border bg-background px-1 text-xs"
            value={c.time}
            onChange={(e) =>
              set({
                chapters: sorted.map((x, j) =>
                  j === idx ? { ...x, time: Number(e.target.value) } : x,
                ),
              })
            }
          />
          <input
            aria-label={`Chapter ${idx + 1} title`}
            className="h-7 flex-1 rounded border border-border bg-background px-2 text-xs"
            value={c.title}
            onChange={(e) =>
              set({
                chapters: sorted.map((x, j) => (j === idx ? { ...x, title: e.target.value } : x)),
              })
            }
          />
          <button
            type="button"
            aria-label={`Remove chapter ${idx + 1}`}
            className="rounded p-1 hover:bg-muted"
            onClick={() => set({ chapters: sorted.filter((_, j) => j !== idx) })}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          set({
            chapters: [
              ...s.chapters,
              { time: Math.round(time * 10) / 10, title: `Chapter ${s.chapters.length + 1}` },
            ],
          })
        }
      >
        <Plus className="h-3.5 w-3.5" /> Chapter at {formatDuration(time)}
      </Button>
    </div>
  );
}

function VideoRules() {
  const [s, set] = useSettings();
  const interactions = useEditor((st) => st.doc.interactions);
  const update = (id: string, patch: Partial<VideoRule>) =>
    set({ rules: s.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  return (
    <div className="flex flex-col gap-2">
      {s.rules.map((r) => (
        <div key={r.id} className="flex flex-col gap-2 rounded-md border border-border p-2">
          <div className="flex items-center gap-1">
            <input
              aria-label="Rule name"
              placeholder="Rule name"
              className="h-7 flex-1 rounded border border-border bg-background px-2 text-xs"
              value={r.name ?? ''}
              onChange={(e) => update(r.id, { name: e.target.value })}
            />
            <button
              type="button"
              aria-label="Delete rule"
              className="rounded p-1 hover:bg-muted"
              onClick={() => set({ rules: s.rules.filter((x) => x.id !== r.id) })}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1 text-xs">
            Check
            <select
              aria-label="Rule trigger"
              className="h-7 rounded border border-border bg-background text-xs"
              value={r.trigger.on}
              onChange={(e) =>
                update(r.id, {
                  trigger:
                    e.target.value === 'time'
                      ? { on: 'time', time: 0 }
                      : e.target.value === 'end'
                        ? { on: 'end' }
                        : { on: 'interaction', interactionId: interactions[0]?.id ?? '' },
                })
              }
            >
              <option value="time">at a time</option>
              <option value="interaction">after an element is answered/clicked</option>
              <option value="end">when the video ends</option>
            </select>
            {r.trigger.on === 'time' && (
              <input
                aria-label="Trigger time"
                type="number"
                min={0}
                className="h-7 w-16 rounded border border-border bg-background px-1 text-xs"
                value={r.trigger.time}
                onChange={(e) =>
                  update(r.id, { trigger: { on: 'time', time: Number(e.target.value) } })
                }
              />
            )}
            {r.trigger.on === 'interaction' && (
              <select
                aria-label="Trigger element"
                className="h-7 rounded border border-border bg-background text-xs"
                value={r.trigger.interactionId}
                onChange={(e) =>
                  update(r.id, { trigger: { on: 'interaction', interactionId: e.target.value } })
                }
              >
                {interactions.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.title || INTERACTION_LABELS[i.type]}
                  </option>
                ))}
              </select>
            )}
          </div>
          <ConditionEditor value={r.when} onChange={(when) => update(r.id, { when })} />
          <RuleActionEditor value={r.then} onChange={(then) => update(r.id, { then })} />
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          set({
            rules: [
              ...s.rules,
              {
                id: newId(),
                name: '',
                trigger: { on: 'end' },
                when: { all: [{ fact: 'score', op: 'gte', value: 70 }] },
                then: { type: 'end' },
              },
            ],
          })
        }
      >
        <Plus className="h-3.5 w-3.5" /> Add rule
      </Button>
    </div>
  );
}

const VAR_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** Variables for this video: set by buttons, shown as {{var.name}}, tested in conditions. */
function Variables() {
  const [settings, set] = useSettings();
  const interactions = useEditor((s) => s.doc.interactions);
  const [name, setName] = useState('');
  const vars = settings.variables ?? [];
  const clean = name.trim().toLowerCase();
  const valid = VAR_NAME.test(clean) && !vars.some((v) => v.name === clean);
  const usedBy = (n: string) =>
    interactions.filter((i) => JSON.stringify([i.config, i.conditions]).includes(`"${n}"`)).length;
  return (
    <>
      <p className="text-[11px] text-muted-foreground">
        Buttons can set, copy or increase variables. Show them in text as {'{{var.name}}'} and use
        them in conditions. Each viewer starts with the starting value.
      </p>
      {vars.map((v, i) => {
        const used = usedBy(v.name);
        return (
          <div key={v.name} className="flex items-end gap-1">
            <code className="mb-1.5 min-w-0 flex-1 truncate text-xs">{v.name}</code>
            <div className="w-32">
              <TextField
                label={`Starting value of ${v.name}`}
                value={v.initial}
                onChange={(initial) =>
                  set({ variables: vars.map((x, j) => (j === i ? { ...x, initial } : x)) })
                }
              />
            </div>
            <button
              type="button"
              aria-label={`Delete variable ${v.name}${used ? ` (used by ${used} element${used > 1 ? 's' : ''})` : ''}`}
              title={used ? `Used by ${used} element${used > 1 ? 's' : ''}` : 'Delete'}
              className="mb-1 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => set({ variables: vars.filter((_, j) => j !== i) })}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
      <div className="flex items-end gap-1">
        <div className="flex-1">
          <TextField label="New variable" value={name} placeholder="points" onChange={setName} />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!valid || vars.length >= 50}
          onClick={() => {
            set({ variables: [...vars, { name: clean, initial: '' }] });
            setName('');
          }}
        >
          <Plus className="mr-1 h-3.5 w-3.5" /> Add
        </Button>
      </div>
      {name && !valid && (
        <span className="text-[11px] text-muted-foreground">
          {vars.some((v) => v.name === clean)
            ? 'That name is taken.'
            : 'Lowercase letters, digits and _, starting with a letter.'}
        </span>
      )}
    </>
  );
}

export function SettingsPanel() {
  const [s, set] = useSettings();
  const title = useEditor((st) => st.doc.title);
  const change = useEditor((st) => st.change);
  const es = s.endScreen;
  const cert = s.certificate;
  return (
    <div className="flex flex-col gap-4 p-3" aria-label="Video settings">
      <TextField
        label="Title"
        value={title}
        onChange={(t) => change((d) => ({ ...d, title: t }), 'title')}
      />
      <Section title="Playback">
        <Toggle
          label="Disable seeking"
          checked={s.disableSeeking}
          onChange={(disableSeeking) => set({ disableSeeking })}
        />
        <Toggle
          label="Prevent skipping ahead"
          checked={s.preventSkipAhead}
          onChange={(preventSkipAhead) => set({ preventSkipAhead })}
          hint="Viewers can rewind but not skip unseen parts."
        />
        <Toggle
          label="Autoplay (muted)"
          checked={s.autoplay}
          onChange={(autoplay) => set({ autoplay })}
        />
        <Toggle
          label="Show branch markers on the progress bar"
          checked={s.showBranchMarkers}
          onChange={(showBranchMarkers) => set({ showBranchMarkers })}
        />
        <Toggle
          label="Searchable transcript panel"
          checked={s.transcriptPanel}
          onChange={(transcriptPanel) => set({ transcriptPanel })}
        />
        <Toggle
          label="Show cookie/tracking consent banner"
          checked={s.consentBanner}
          onChange={(consentBanner) => set({ consentBanner })}
        />
      </Section>
      <Section title="Chapters">
        <Chapters />
      </Section>
      <Section title="Completion & scoring">
        <Toggle
          label="Require completion"
          checked={s.requireCompletion}
          onChange={(requireCompletion) => set({ requireCompletion })}
          hint="Session counts as complete only after watching to the end and answering required questions."
        />
        <Row>
          <NumberField
            label="Passing score"
            suffix="%"
            min={0}
            max={100}
            value={s.passingScore}
            onChange={(passingScore) => set({ passingScore })}
          />
          <NumberField
            label="Max attempts"
            min={1}
            max={100}
            value={s.maxAttempts}
            onChange={(maxAttempts) => set({ maxAttempts })}
          />
        </Row>
        <div className="flex gap-2 text-[11px]">
          {s.passingScore !== null && (
            <button type="button" className="underline" onClick={() => set({ passingScore: null })}>
              Clear passing score
            </button>
          )}
          {s.maxAttempts !== null && (
            <button type="button" className="underline" onClick={() => set({ maxAttempts: null })}>
              Unlimited attempts
            </button>
          )}
        </div>
        <Toggle
          label="Issue a certificate (PDF)"
          checked={cert.enabled}
          onChange={(enabled) => set({ certificate: { ...cert, enabled } })}
        />
        {cert.enabled && (
          <>
            <TextField
              label="Certificate title"
              value={cert.title}
              onChange={(t) => set({ certificate: { ...cert, title: t } })}
            />
            <TextArea
              label="Certificate text"
              value={cert.body}
              onChange={(body) => set({ certificate: { ...cert, body } })}
              rows={2}
            />
            <TextField
              label="Issued by"
              value={cert.issuer}
              onChange={(issuer) => set({ certificate: { ...cert, issuer } })}
            />
            <Toggle
              label="Only when the viewer passes"
              checked={cert.requirePass}
              onChange={(requirePass) => set({ certificate: { ...cert, requirePass } })}
            />
          </>
        )}
      </Section>
      <Section title="Access">
        <SelectField
          label="Viewer identity"
          value={s.requireIdentity}
          options={[
            { value: 'none', label: 'Anonymous allowed' },
            { value: 'email', label: 'Ask for email first' },
            { value: 'link', label: 'Personalized link required' },
          ]}
          onChange={(requireIdentity) => set({ requireIdentity })}
        />
        <PasswordControl />
        <TextArea
          label="Allowed embed domains"
          rows={2}
          value={s.domainWhitelist.join('\n')}
          onChange={(v) =>
            set({
              domainWhitelist: v
                .split(/[\n,]/)
                .map((d) => d.trim().toLowerCase())
                .filter((d, i, a) => d || i === a.length - 1)
                .slice(0, 100),
            })
          }
          hint="One per line, e.g. example.com. Empty = embed anywhere."
        />
        <TextField
          label="Link expires"
          type="datetime-local"
          value={s.expiresAt ? s.expiresAt.slice(0, 16) : ''}
          onChange={(v) => set({ expiresAt: v ? new Date(v).toISOString() : null })}
        />
      </Section>
      <Section title="End screen">
        <Toggle
          label="Show end screen"
          checked={es.enabled}
          onChange={(enabled) => set({ endScreen: { ...es, enabled } })}
        />
        {es.enabled && (
          <>
            <TextField
              label="Heading"
              value={es.heading}
              onChange={(heading) => set({ endScreen: { ...es, heading } })}
            />
            <TextArea
              label="Message"
              value={es.body}
              onChange={(body) => set({ endScreen: { ...es, body } })}
              rows={2}
            />
            <Toggle
              label="Replay button"
              checked={es.showReplay}
              onChange={(showReplay) => set({ endScreen: { ...es, showReplay } })}
            />
            <Row>
              <TextField
                label="CTA label"
                value={es.cta?.label}
                onChange={(label) =>
                  set({
                    endScreen: {
                      ...es,
                      cta: label || es.cta?.url ? { label, url: es.cta?.url ?? 'https://' } : null,
                    },
                  })
                }
              />
              <TextField
                label="CTA URL"
                value={es.cta?.url}
                onChange={(url) =>
                  set({ endScreen: { ...es, cta: { label: es.cta?.label ?? 'Learn more', url } } })
                }
              />
            </Row>
          </>
        )}
      </Section>
      <Section title="Variables">
        <Variables />
      </Section>
      <Section title="Rules">
        <p className="text-[11px] text-muted-foreground">
          Video-level logic, e.g. send viewers who score under 70% back to a review chapter.
        </p>
        <VideoRules />
      </Section>
    </div>
  );
}
