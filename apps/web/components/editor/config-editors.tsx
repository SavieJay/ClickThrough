'use client';

import { Plus, Trash2 } from 'lucide-react';
import type {
  ClickAction,
  Interaction,
  InteractionConfig,
  InteractionType,
} from '@clickthrough/shared';
import { Button } from '@/components/ui/button';
import { ActionEditor } from './action-editor';
import { NumberField, Row, Section, SelectField, TextArea, TextField, Toggle } from './fields';
import { newId, useEditor } from './store';
import { RewriteControl } from './genie-panel';

type Cfg = Record<string, unknown>;
type Props<T extends InteractionType> = {
  item: Interaction<T>;
  set: (patch: Partial<InteractionConfig<T>>) => void;
};

function IconButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      onClick={onClick}
    >
      <Trash2 className="h-3.5 w-3.5" />
    </button>
  );
}

function QuestionCommon({ item, set }: Props<'question.free_text'>) {
  const c = item.config;
  return (
    <>
      <TextArea
        label="Question"
        value={c.prompt}
        onChange={(prompt) => set({ prompt })}
        rows={2}
        hint="Supports merge tags like {{viewer.first_name}}."
      />
      <RewriteControl value={c.prompt} onChange={(prompt) => set({ prompt })} />
      <Section title="Scoring & behavior">
        <Row>
          <NumberField
            label="Points"
            min={0}
            max={1000}
            value={c.points}
            onChange={(points) => set({ points })}
          />
          <NumberField
            label="Retries allowed"
            min={0}
            max={20}
            value={c.retryLimit}
            onChange={(retryLimit) => set({ retryLimit })}
          />
        </Row>
        <Toggle label="Required" checked={c.required} onChange={(required) => set({ required })} />
        <Toggle
          label="Must answer to continue"
          checked={c.mustAnswerToContinue}
          onChange={(mustAnswerToContinue) => set({ mustAnswerToContinue })}
          hint="Viewer can't resume playback until they answer."
        />
        <Toggle
          label="Reveal correct answer after submitting"
          checked={c.showCorrectAnswer}
          onChange={(showCorrectAnswer) => set({ showCorrectAnswer })}
        />
        <TextField
          label="Submit button label"
          value={c.submitLabel}
          placeholder="Submit"
          onChange={(submitLabel) => set({ submitLabel })}
        />
        <TextField
          label="Feedback when correct"
          value={c.feedbackCorrect}
          onChange={(feedbackCorrect) => set({ feedbackCorrect })}
        />
        <TextField
          label="Feedback when incorrect"
          value={c.feedbackIncorrect}
          onChange={(feedbackIncorrect) => set({ feedbackIncorrect })}
        />
      </Section>
    </>
  );
}

function MultipleChoice({ item, set }: Props<'question.multiple_choice'>) {
  const c = item.config;
  const interactions = useEditor((s) => s.doc.interactions);
  const results = interactions.filter(
    (i) => i.type === 'quiz.result',
  ) as Interaction<'quiz.result'>[];
  const outcomes = results.flatMap((r) => r.config.results);
  const edges = useEditor((s) => s.doc.edges);
  const scenes = useEditor((s) => s.doc.scenes);
  const change = useEditor((s) => s.change);
  const setOptions = (options: typeof c.options) => set({ options });
  const branchFor = (optionId: string) =>
    edges.find((e) => e.fromInteractionId === item.id && e.fromOptionId === optionId);
  const setBranch = (optionId: string, sceneId: string) =>
    change((d) => {
      const rest = d.edges.filter(
        (e) => !(e.fromInteractionId === item.id && e.fromOptionId === optionId),
      );
      if (!sceneId) return { ...d, edges: rest };
      const prev = branchFor(optionId);
      return {
        ...d,
        edges: [
          ...rest,
          {
            id: prev?.id ?? newId(),
            fromInteractionId: item.id,
            fromOptionId: optionId,
            fromSceneId: item.sceneId ?? null,
            toSceneId: sceneId,
            label: c.options.find((o) => o.id === optionId)?.label ?? null,
          },
        ],
      };
    });

  return (
    <>
      <QuestionCommon
        item={item as unknown as Interaction<'question.free_text'>}
        set={set as never}
      />
      <Section title="Answer options">
        <Toggle
          label="Allow multiple answers"
          checked={c.multiple}
          onChange={(multiple) => set({ multiple })}
        />
        <Toggle
          label="Shuffle options"
          checked={c.shuffle}
          onChange={(shuffle) => set({ shuffle })}
        />
        {c.options.map((o, idx) => (
          <div key={o.id} className="flex flex-col gap-1.5 rounded-md border border-border p-2">
            <div className="flex items-center gap-1">
              <input
                type={c.multiple ? 'checkbox' : 'radio'}
                name={`correct-${item.id}`}
                aria-label={`Mark option ${idx + 1} correct`}
                checked={!!o.correct}
                onChange={(e) =>
                  setOptions(
                    c.options.map((x) =>
                      x.id === o.id
                        ? { ...x, correct: e.target.checked }
                        : c.multiple
                          ? x
                          : { ...x, correct: false },
                    ),
                  )
                }
              />
              <input
                aria-label={`Option ${idx + 1} label`}
                className="h-7 flex-1 rounded border border-border bg-background px-2 text-sm"
                value={o.label}
                onChange={(e) =>
                  setOptions(
                    c.options.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)),
                  )
                }
              />
              {c.options.length > 1 && (
                <IconButton
                  label={`Remove option ${idx + 1}`}
                  onClick={() => setOptions(c.options.filter((x) => x.id !== o.id))}
                />
              )}
            </div>
            <input
              aria-label={`Option ${idx + 1} feedback`}
              placeholder="Feedback (optional)"
              className="h-7 rounded border border-border bg-background px-2 text-xs"
              value={o.feedback ?? ''}
              onChange={(e) =>
                setOptions(
                  c.options.map((x) =>
                    x.id === o.id ? { ...x, feedback: e.target.value || undefined } : x,
                  ),
                )
              }
            />
            {scenes.length > 0 && (
              <label className="flex items-center gap-1 text-xs">
                Branch to
                <select
                  className="h-7 flex-1 rounded border border-border bg-background text-xs"
                  value={branchFor(o.id)?.toSceneId ?? ''}
                  onChange={(e) => setBranch(o.id, e.target.value)}
                >
                  <option value="">— continue —</option>
                  {scenes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {outcomes.length > 0 && (
              <div className="flex flex-wrap gap-1 text-[11px]">
                {outcomes.map((r) => (
                  <label key={r.id} className="flex items-center gap-1">
                    {r.title}
                    <input
                      type="number"
                      className="h-6 w-12 rounded border border-border bg-background px-1"
                      value={o.outcomes?.[r.id] ?? 0}
                      onChange={(e) =>
                        setOptions(
                          c.options.map((x) =>
                            x.id === o.id
                              ? {
                                  ...x,
                                  outcomes: { ...x.outcomes, [r.id]: Number(e.target.value) },
                                }
                              : x,
                          ),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={c.options.length >= 20}
          onClick={() =>
            setOptions([
              ...c.options,
              { id: newId(), label: `Option ${String.fromCharCode(65 + c.options.length)}` },
            ])
          }
        >
          <Plus className="h-3.5 w-3.5" /> Add option
        </Button>
      </Section>
    </>
  );
}

function TrueFalse({ item, set }: Props<'question.true_false'>) {
  const c = item.config;
  return (
    <>
      <QuestionCommon
        item={item as unknown as Interaction<'question.free_text'>}
        set={set as never}
      />
      <Section title="Answers">
        <Row>
          <TextField
            label="True label"
            value={c.trueLabel}
            onChange={(trueLabel) => set({ trueLabel })}
          />
          <TextField
            label="False label"
            value={c.falseLabel}
            onChange={(falseLabel) => set({ falseLabel })}
          />
        </Row>
        <SelectField
          label="Correct answer"
          value={c.correct === null ? 'none' : String(c.correct)}
          options={[
            { value: 'none', label: 'Not graded' },
            { value: 'true', label: c.trueLabel },
            { value: 'false', label: c.falseLabel },
          ]}
          onChange={(v) => set({ correct: v === 'none' ? null : v === 'true' })}
        />
      </Section>
    </>
  );
}

function FreeText({ item, set }: Props<'question.free_text'>) {
  const c = item.config;
  return (
    <>
      <QuestionCommon item={item} set={set} />
      <Section title="Response">
        <TextField
          label="Placeholder"
          value={c.placeholder}
          onChange={(placeholder) => set({ placeholder })}
        />
        <Toggle
          label="Multi-line"
          checked={c.multiline}
          onChange={(multiline) => set({ multiline })}
        />
        <NumberField
          label="Max length"
          min={1}
          max={10000}
          value={c.maxLength}
          onChange={(maxLength) => set({ maxLength })}
        />
        <TextArea
          label="Accepted answers"
          value={c.acceptedAnswers.join('\n')}
          onChange={(v) =>
            set({
              acceptedAnswers: v
                .split('\n')
                .filter((s, i, a) => s.trim() || i === a.length - 1)
                .slice(0, 50),
            })
          }
          hint="One per line. Leave empty for ungraded responses."
        />
      </Section>
    </>
  );
}

function Rating({ item, set }: Props<'question.rating'>) {
  const c = item.config;
  return (
    <>
      <QuestionCommon
        item={item as unknown as Interaction<'question.free_text'>}
        set={set as never}
      />
      <Section title="Scale">
        <SelectField
          label="Style"
          value={c.mode}
          options={[
            { value: 'stars', label: 'Stars' },
            { value: 'nps', label: 'NPS (0–10)' },
            { value: 'scale', label: 'Numeric scale' },
          ]}
          onChange={(mode) => set({ mode, scale: mode === 'nps' ? 10 : c.scale })}
        />
        {c.mode !== 'nps' && (
          <NumberField
            label="Points on scale"
            min={3}
            max={10}
            value={c.scale}
            onChange={(scale) => set({ scale })}
          />
        )}
        <Row>
          <TextField
            label="Low label"
            value={c.lowLabel}
            onChange={(lowLabel) => set({ lowLabel })}
          />
          <TextField
            label="High label"
            value={c.highLabel}
            onChange={(highLabel) => set({ highLabel })}
          />
        </Row>
      </Section>
    </>
  );
}

function Recording({ item, set }: Props<'question.audio'>) {
  return (
    <>
      <QuestionCommon
        item={item as unknown as Interaction<'question.free_text'>}
        set={set as never}
      />
      <Section title="Recording">
        <NumberField
          label="Max duration"
          suffix="s"
          min={5}
          max={600}
          value={item.config.maxDurationSec}
          onChange={(maxDurationSec) => set({ maxDurationSec })}
        />
      </Section>
    </>
  );
}

function DrawingQ({ item, set }: Props<'question.drawing'>) {
  return (
    <>
      <QuestionCommon
        item={item as unknown as Interaction<'question.free_text'>}
        set={set as never}
      />
      <Section title="Canvas">
        <TextField
          label="Background image URL"
          value={item.config.backgroundImageUrl}
          onChange={(v) => set({ backgroundImageUrl: v || undefined })}
        />
      </Section>
    </>
  );
}

function ButtonCfg({ item, set }: Props<'button'>) {
  return (
    <>
      <TextField label="Label" value={item.config.label} onChange={(label) => set({ label })} />
      <Section title="Action">
        <ActionEditor
          value={item.config.action}
          onChange={(action: ClickAction) => set({ action })}
        />
      </Section>
    </>
  );
}

function HotspotCfg({ item, set }: Props<'hotspot'>) {
  const c = item.config;
  const time = useEditor((s) => s.time);
  const addKeyframe = () => {
    const t = Math.round(time * 10) / 10;
    const kf = { t, x: item.x, y: item.y, width: item.width, height: item.height };
    set({ keyframes: [...c.keyframes.filter((k) => k.t !== t), kf].sort((a, b) => a.t - b.t) });
  };
  return (
    <>
      <TextField
        label="Accessible label"
        value={c.label}
        onChange={(label) => set({ label })}
        hint="Announced to screen readers."
      />
      <SelectField
        label="Appearance"
        value={c.appearance}
        options={[
          { value: 'pulse', label: 'Pulsing' },
          { value: 'outline', label: 'Outline' },
          { value: 'invisible', label: 'Invisible' },
        ]}
        onChange={(appearance) => set({ appearance })}
      />
      <Section title="Action">
        <ActionEditor value={c.action} onChange={(action) => set({ action })} />
      </Section>
      <Section title="Motion keyframes">
        <SelectField
          label="Easing"
          value={c.easing}
          options={[
            { value: 'linear', label: 'Linear' },
            { value: 'ease-in-out', label: 'Ease in-out' },
            { value: 'step', label: 'Step' },
          ]}
          onChange={(easing) => set({ easing })}
        />
        <p className="text-[11px] text-muted-foreground">
          Move the playhead, drag the hotspot on the video, then add a keyframe. Dragging at an
          existing keyframe updates it.
        </p>
        <ul className="flex flex-col gap-1">
          {c.keyframes.map((k) => (
            <li
              key={k.t}
              className="flex items-center justify-between rounded border border-border px-2 py-1 text-xs"
            >
              <span>
                {k.t.toFixed(1)}s · {k.x.toFixed(0)}%, {k.y.toFixed(0)}%
              </span>
              <IconButton
                label={`Remove keyframe at ${k.t.toFixed(1)} seconds`}
                onClick={() => set({ keyframes: c.keyframes.filter((x) => x.t !== k.t) })}
              />
            </li>
          ))}
        </ul>
        <Button type="button" variant="outline" size="sm" onClick={addKeyframe}>
          <Plus className="h-3.5 w-3.5" /> Keyframe at playhead
        </Button>
      </Section>
    </>
  );
}

const FIELD_TYPES = [
  'name',
  'email',
  'phone',
  'text',
  'textarea',
  'number',
  'select',
  'checkbox',
] as const;

function FormCfg({ item, set }: Props<'form'>) {
  const c = item.config;
  const setFields = (fields: typeof c.fields) => set({ fields });
  return (
    <>
      <TextField label="Heading" value={c.heading} onChange={(heading) => set({ heading })} />
      <TextArea
        label="Description"
        value={c.description}
        onChange={(description) => set({ description })}
        rows={2}
      />
      <Section title="Fields">
        {c.fields.map((f, idx) => (
          <div key={f.id} className="flex flex-col gap-1.5 rounded-md border border-border p-2">
            <div className="flex items-center gap-1">
              <select
                aria-label={`Field ${idx + 1} type`}
                className="h-7 rounded border border-border bg-background text-xs"
                value={f.type}
                onChange={(e) =>
                  setFields(
                    c.fields.map((x) =>
                      x.id === f.id
                        ? { ...x, type: e.target.value as (typeof FIELD_TYPES)[number] }
                        : x,
                    ),
                  )
                }
              >
                {FIELD_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              <input
                aria-label={`Field ${idx + 1} label`}
                className="h-7 flex-1 rounded border border-border bg-background px-2 text-sm"
                value={f.label}
                onChange={(e) =>
                  setFields(
                    c.fields.map((x) => (x.id === f.id ? { ...x, label: e.target.value } : x)),
                  )
                }
              />
              {c.fields.length > 1 && (
                <IconButton
                  label={`Remove field ${idx + 1}`}
                  onClick={() => setFields(c.fields.filter((x) => x.id !== f.id))}
                />
              )}
            </div>
            <div className="flex items-center gap-3 text-xs">
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={f.required}
                  onChange={(e) =>
                    setFields(
                      c.fields.map((x) =>
                        x.id === f.id ? { ...x, required: e.target.checked } : x,
                      ),
                    )
                  }
                />{' '}
                Required
              </label>
              <label className="flex flex-1 items-center gap-1">
                Save as
                <input
                  aria-label={`Field ${idx + 1} viewer attribute`}
                  placeholder="attribute"
                  className="h-6 flex-1 rounded border border-border bg-background px-1"
                  value={f.attribute ?? ''}
                  onChange={(e) =>
                    setFields(
                      c.fields.map((x) =>
                        x.id === f.id
                          ? {
                              ...x,
                              attribute:
                                e.target.value
                                  .toLowerCase()
                                  .replace(/[^a-z0-9_]/g, '')
                                  .slice(0, 40) || undefined,
                            }
                          : x,
                      ),
                    )
                  }
                />
              </label>
            </div>
            {f.type === 'select' && (
              <input
                aria-label={`Field ${idx + 1} choices`}
                placeholder="Choices, comma separated"
                className="h-7 rounded border border-border bg-background px-2 text-xs"
                value={(f.options ?? []).join(', ')}
                onChange={(e) =>
                  setFields(
                    c.fields.map((x) =>
                      x.id === f.id
                        ? { ...x, options: e.target.value.split(',').map((s) => s.trimStart()) }
                        : x,
                    ),
                  )
                }
              />
            )}
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={c.fields.length >= 20}
          onClick={() =>
            setFields([
              ...c.fields,
              { id: newId(), type: 'text', label: 'New field', required: false },
            ])
          }
        >
          <Plus className="h-3.5 w-3.5" /> Add field
        </Button>
      </Section>
      <Section title="Submission">
        <TextField
          label="Submit label"
          value={c.submitLabel}
          onChange={(submitLabel) => set({ submitLabel })}
        />
        <TextField
          label="Success message"
          value={c.successMessage}
          onChange={(successMessage) => set({ successMessage })}
        />
        <Toggle
          label="Identifies the viewer"
          checked={c.identifiesViewer}
          onChange={(identifiesViewer) => set({ identifiesViewer })}
          hint="Name/email fields attach this session to a viewer record."
        />
        <Toggle
          label="Viewer can skip"
          checked={c.skippable}
          onChange={(skippable) => set({ skippable })}
        />
        <Toggle
          label="Ask for consent"
          checked={!!c.consent}
          onChange={(on) =>
            set({
              consent: on ? { required: true, label: 'I agree to be contacted about this.' } : null,
            })
          }
        />
        {c.consent && (
          <>
            <TextField
              label="Consent text"
              value={c.consent.label}
              onChange={(label) => set({ consent: { ...c.consent!, label } })}
            />
            <Toggle
              label="Consent required to submit"
              checked={c.consent.required}
              onChange={(required) => set({ consent: { ...c.consent!, required } })}
            />
          </>
        )}
      </Section>
    </>
  );
}

function TextCfg({ item, set }: Props<'text'>) {
  return (
    <>
      <TextArea
        label="Text"
        rows={4}
        value={item.config.text}
        onChange={(text) => set({ text })}
        hint="Merge tags: {{viewer.first_name | there}}, {{account.company}}, {{param.ref}}."
      />
      <SelectField
        label="Alignment"
        value={item.config.align}
        options={[
          { value: 'left', label: 'Left' },
          { value: 'center', label: 'Center' },
          { value: 'right', label: 'Right' },
        ]}
        onChange={(align) => set({ align })}
      />
    </>
  );
}

function ImageCfg({ item, set }: Props<'image'>) {
  return (
    <>
      <TextField label="Image URL" value={item.config.url} onChange={(url) => set({ url })} />
      <TextField
        label="Alt text"
        value={item.config.alt}
        onChange={(alt) => set({ alt })}
        hint="Describe the image for screen readers. Leave empty if decorative."
      />
      <TextField
        label="Link (optional)"
        value={item.config.link}
        onChange={(v) => set({ link: v || undefined })}
      />
    </>
  );
}

function ShapeCfg({ item, set }: Props<'shape'>) {
  return (
    <SelectField
      label="Shape"
      value={item.config.shape}
      options={[
        { value: 'rect', label: 'Rectangle' },
        { value: 'ellipse', label: 'Ellipse' },
        { value: 'arrow', label: 'Arrow' },
        { value: 'line', label: 'Line' },
      ]}
      onChange={(shape) => set({ shape })}
    />
  );
}

function DrawingCfg({ item, set }: Props<'drawing'>) {
  const drawMode = useEditor((s) => s.drawMode);
  const drawColor = useEditor((s) => s.drawColor);
  const setDrawMode = useEditor((s) => s.setDrawMode);
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {item.config.paths.length} stroke(s). Turn on pen mode, then draw inside the element on the
        video.
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={drawMode ? 'default' : 'outline'}
          aria-pressed={drawMode}
          onClick={() => setDrawMode(!drawMode)}
        >
          {drawMode ? 'Pen on' : 'Pen off'}
        </Button>
        <input
          type="color"
          aria-label="Pen color"
          className="h-8 w-10 rounded border border-border"
          value={drawColor}
          onChange={(e) => setDrawMode(drawMode, e.target.value)}
        />
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => set({ paths: [] })}
        disabled={!item.config.paths.length}
      >
        Clear drawing
      </Button>
    </>
  );
}

function MediaCfg({ item, set }: Props<'media'>) {
  const c = item.config;
  return (
    <>
      <SelectField
        label="Kind"
        value={c.kind}
        options={[
          { value: 'video', label: 'Video' },
          { value: 'audio', label: 'Audio' },
        ]}
        onChange={(kind) => set({ kind })}
      />
      <TextField
        label="File URL"
        value={c.url}
        onChange={(url) => set({ url })}
        hint="MP4, WebM, MP3 or HLS URL."
      />
      <Toggle label="Autoplay" checked={c.autoplay} onChange={(autoplay) => set({ autoplay })} />
      <Toggle label="Muted" checked={c.muted} onChange={(muted) => set({ muted })} />
      <Toggle label="Loop" checked={c.loop} onChange={(loop) => set({ loop })} />
      <Toggle
        label="Pause main video while playing"
        checked={c.pauseMain}
        onChange={(pauseMain) => set({ pauseMain })}
      />
    </>
  );
}

function CalendarCfg({ item, set }: Props<'calendar'>) {
  const c = item.config;
  return (
    <>
      <SelectField
        label="Scheduling tool"
        value={c.provider}
        options={[
          { value: 'calendly', label: 'Calendly' },
          { value: 'cal', label: 'Cal.com' },
          { value: 'hubspot', label: 'HubSpot Meetings' },
          { value: 'other', label: 'Other (embed URL)' },
        ]}
        onChange={(provider) => set({ provider })}
      />
      <TextField label="Booking page URL" value={c.url} onChange={(url) => set({ url })} />
      <TextField label="Heading" value={c.heading} onChange={(heading) => set({ heading })} />
    </>
  );
}

function GateCfg({ item, set }: Props<'gate'>) {
  const c = item.config;
  return (
    <>
      <SelectField
        label="Gate type"
        value={c.mode}
        options={[
          { value: 'email', label: 'Email required' },
          { value: 'payment', label: 'Payment (Stripe)' },
        ]}
        onChange={(mode) =>
          set({ mode, priceCents: mode === 'payment' ? (c.priceCents ?? 500) : c.priceCents })
        }
      />
      <TextField label="Heading" value={c.heading} onChange={(heading) => set({ heading })} />
      <TextArea
        label="Description"
        value={c.description}
        onChange={(description) => set({ description })}
        rows={2}
      />
      {c.mode === 'payment' && (
        <>
          <Row>
            <NumberField
              label="Price"
              step={0.01}
              min={0.5}
              value={(c.priceCents ?? 0) / 100}
              onChange={(v) => set({ priceCents: Math.round(v * 100) })}
            />
            <TextField
              label="Currency"
              value={c.currency}
              onChange={(currency) => set({ currency: currency.toLowerCase().slice(0, 3) })}
            />
          </Row>
          <TextField
            label="Product name"
            value={c.productName}
            onChange={(productName) => set({ productName })}
          />
        </>
      )}
    </>
  );
}

function QuizResultCfg({ item, set }: Props<'quiz.result'>) {
  const c = item.config;
  const setResults = (results: typeof c.results) => set({ results });
  return (
    <>
      <TextField label="Heading" value={c.heading} onChange={(heading) => set({ heading })} />
      <p className="text-[11px] text-muted-foreground">
        Weight each result from the answer options of multiple-choice questions. The highest total
        is recommended.
      </p>
      <Section title="Possible results">
        {c.results.map((r, idx) => (
          <div key={r.id} className="flex flex-col gap-1.5 rounded-md border border-border p-2">
            <div className="flex items-center gap-1">
              <input
                aria-label={`Result ${idx + 1} title`}
                className="h-7 flex-1 rounded border border-border bg-background px-2 text-sm"
                value={r.title}
                onChange={(e) =>
                  setResults(
                    c.results.map((x) => (x.id === r.id ? { ...x, title: e.target.value } : x)),
                  )
                }
              />
              {c.results.length > 1 && (
                <IconButton
                  label={`Remove result ${idx + 1}`}
                  onClick={() => setResults(c.results.filter((x) => x.id !== r.id))}
                />
              )}
            </div>
            <input
              aria-label={`Result ${idx + 1} description`}
              placeholder="Description"
              className="h-7 rounded border border-border bg-background px-2 text-xs"
              value={r.description ?? ''}
              onChange={(e) =>
                setResults(
                  c.results.map((x) =>
                    x.id === r.id ? { ...x, description: e.target.value || undefined } : x,
                  ),
                )
              }
            />
            <input
              aria-label={`Result ${idx + 1} link`}
              placeholder="https://… (optional)"
              className="h-7 rounded border border-border bg-background px-2 text-xs"
              value={r.url ?? ''}
              onChange={(e) =>
                setResults(
                  c.results.map((x) =>
                    x.id === r.id ? { ...x, url: e.target.value || undefined } : x,
                  ),
                )
              }
            />
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setResults([...c.results, { id: newId(), title: 'New result' }])}
        >
          <Plus className="h-3.5 w-3.5" /> Add result
        </Button>
      </Section>
    </>
  );
}

const EDITORS: { [K in InteractionType]: (p: Props<K>) => React.ReactNode } = {
  'question.multiple_choice': MultipleChoice,
  'question.true_false': TrueFalse,
  'question.free_text': FreeText,
  'question.rating': Rating,
  'question.audio': Recording,
  'question.video': Recording as unknown as (p: Props<'question.video'>) => React.ReactNode,
  'question.drawing': DrawingQ,
  button: ButtonCfg,
  hotspot: HotspotCfg,
  form: FormCfg,
  text: TextCfg,
  image: ImageCfg,
  shape: ShapeCfg,
  drawing: DrawingCfg,
  media: MediaCfg,
  calendar: CalendarCfg,
  gate: GateCfg,
  'quiz.result': QuizResultCfg,
};

export function ConfigEditor({ item }: { item: Interaction }) {
  const updateInteraction = useEditor((s) => s.updateInteraction);
  const Editor = EDITORS[item.type] as (p: Props<InteractionType>) => React.ReactNode;
  const set = (patch: Cfg) =>
    updateInteraction(
      item.id,
      (i) => ({ ...i, config: { ...(i.config as Cfg), ...patch } as never }),
      `config:${item.id}:${Object.keys(patch).join(',')}`,
    );
  return <Editor item={item} set={set as never} />;
}
