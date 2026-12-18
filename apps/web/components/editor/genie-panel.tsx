'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { defaultInteraction, type Interaction } from '@clickthrough/shared';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { formatDuration } from '@/lib/types';
import { NumberField, Section, SelectField, TextArea, TextField, Toggle } from './fields';
import { newId, useEditor } from './store';

interface Status {
  provider: string;
  model: string;
  offline: boolean;
  dubbing: boolean;
  languages: { code: string; name: string }[];
  quota: { enabled: boolean; used: number; limit: number | null };
}
interface Citation {
  start: number;
  end: number;
  text: string;
}
interface Suggestion {
  kind: 'multiple_choice' | 'true_false';
  prompt: string;
  options: { label: string; correct: boolean }[];
  explanation: string;
  time: number;
}
interface Translation {
  id: string;
  lang: string;
  language: string;
  status: 'queued' | 'running' | 'ready' | 'failed';
  error: string | null;
  outdated: boolean;
  dubStatus: string;
  dubMessage: string | null;
}

const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Run one Genie call with busy/error state. */
function useCall() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const call = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errMsg(e, 'Genie could not complete that request'));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, call };
}

function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-xs text-red-700">
      {error}
    </p>
  ) : null;
}

function Busy({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <>
      {busy ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      ) : (
        <Sparkles className="h-4 w-4" aria-hidden />
      )}
      {children}
    </>
  );
}

function TranscriptSection({ onIndexed }: { onIndexed: () => void }) {
  const videoId = useEditor((s) => s.videoId);
  const [info, setInfo] = useState<{ cues: number; chunks: number; label: string | null } | null>(
    null,
  );
  const [text, setText] = useState('');
  const [lang, setLang] = useState('en');
  const { busy, error, call } = useCall();
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const t = await api<{
      cues: unknown[];
      indexedChunks: number;
      track: { label: string } | null;
    }>(`/v1/videos/${videoId}/transcript`);
    setInfo({ cues: t.cues.length, chunks: t.indexedChunks, label: t.track?.label ?? null });
  }, [videoId]);
  useEffect(() => {
    void load().catch(() => setInfo({ cues: 0, chunks: 0, label: null }));
  }, [load]);

  const save = async () => {
    setMsg(null);
    const r = await call(() =>
      api<{ cues: number; indexedChunks: number }>(`/v1/videos/${videoId}/transcript`, {
        method: 'PUT',
        body: { text, lang },
      }),
    );
    if (r) {
      setMsg(`Saved ${r.cues} caption lines and indexed ${r.indexedChunks} passages.`);
      setText('');
      await load();
      onIndexed();
    }
  };

  return (
    <Section title="Transcript">
      <p className="text-xs text-muted-foreground">
        {info === null
          ? 'Loading…'
          : info.cues
            ? `${info.label ?? 'Captions'}: ${info.cues} lines, ${info.chunks} passages indexed.`
            : 'No transcript yet. Genie needs one to answer questions and write quizzes.'}
      </p>
      <TextArea
        label="Paste a transcript"
        value={text}
        onChange={setText}
        rows={4}
        hint="Plain text or WebVTT/SRT. Plain text is spread across the video's length."
      />
      <div className="flex flex-col gap-1">
        <label htmlFor="genie-transcript-file" className="text-xs font-medium">
          Or upload a file
        </label>
        <input
          id="genie-transcript-file"
          type="file"
          accept=".vtt,.srt,.txt,text/vtt,text/plain"
          className="text-xs"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f && f.size < 4_000_000) setText(await f.text());
          }}
        />
      </div>
      <TextField label="Language code" value={lang} onChange={setLang} />
      <Button size="sm" onClick={() => void save()} disabled={busy || !text.trim()}>
        <Busy busy={busy}>Save transcript</Busy>
      </Button>
      {msg && (
        <p role="status" className="text-xs text-green-800">
          {msg}
        </p>
      )}
      <ErrorText error={error} />
    </Section>
  );
}

function AskSection() {
  const videoId = useEditor((s) => s.videoId);
  const setTime = useEditor((s) => s.setTime);
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ answer: string; found: boolean; citations: Citation[] } | null>(
    null,
  );
  const { busy, error, call } = useCall();
  return (
    <Section title="Ask about this video">
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await call(() =>
            api<{ answer: string; found: boolean; citations: Citation[] }>(
              `/v1/videos/${videoId}/ai/ask`,
              {
                method: 'POST',
                body: { question: q },
              },
            ),
          );
          if (r) setRes(r);
        }}
      >
        <TextField
          label="Question"
          value={q}
          onChange={setQ}
          placeholder="What does it say about…?"
        />
        <Button size="sm" type="submit" disabled={busy || q.trim().length < 2}>
          <Busy busy={busy}>Ask Genie</Busy>
        </Button>
      </form>
      <ErrorText error={error} />
      {res && (
        <div className="rounded-md bg-muted p-2 text-xs" aria-live="polite">
          <p>{res.answer}</p>
          {res.citations.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1">
              {res.citations.map((c) => (
                <li key={c.start}>
                  <button
                    type="button"
                    className="rounded border border-border bg-background px-1.5 py-0.5 font-mono"
                    title={c.text}
                    onClick={() => setTime(c.start)}
                  >
                    {formatDuration(c.start)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}

/** Turn a suggestion into a real question element (answer key included). */
function toInteraction(s: Suggestion): Interaction {
  if (s.kind === 'true_false') {
    const it = defaultInteraction(
      'question.true_false',
      s.time,
      newId,
    ) as Interaction<'question.true_false'>;
    it.config.prompt = s.prompt;
    it.config.correct = s.options.find((o) => o.correct)?.label.toLowerCase() === 'true';
    it.config.feedbackIncorrect = s.explanation || undefined;
    it.pauseVideo = true;
    it.title = 'Genie: true/false';
    return it;
  }
  const it = defaultInteraction(
    'question.multiple_choice',
    s.time,
    newId,
  ) as Interaction<'question.multiple_choice'>;
  it.config.prompt = s.prompt;
  it.config.options = s.options.map((o) => ({ id: newId(), label: o.label, correct: o.correct }));
  it.config.feedbackIncorrect = s.explanation || undefined;
  it.config.points = 10;
  it.pauseVideo = true;
  it.title = 'Genie: quiz question';
  return it;
}

function QuestionsSection() {
  const videoId = useEditor((s) => s.videoId);
  const change = useEditor((s) => s.change);
  const select = useEditor((s) => s.select);
  const [count, setCount] = useState(3);
  const [tf, setTf] = useState(false);
  const [list, setList] = useState<Suggestion[]>([]);
  const { busy, error, call } = useCall();
  const add = (items: Suggestion[]) => {
    const made = items.map(toInteraction);
    change(
      (d) => ({ ...d, interactions: [...d.interactions, ...made] }),
      `genie:add:${Date.now()}`,
    );
    if (made[0]) select(made[0].id);
    setList((l) => l.filter((x) => !items.includes(x)));
  };
  return (
    <Section title="Quiz questions">
      <NumberField
        label="How many"
        min={1}
        max={10}
        value={count}
        onChange={(n) => setCount(n ?? 3)}
      />
      <Toggle label="Include true/false" checked={tf} onChange={setTf} />
      <Button
        size="sm"
        disabled={busy}
        onClick={async () => {
          const r = await call(() =>
            api<{ questions: Suggestion[] }>(`/v1/videos/${videoId}/ai/questions`, {
              method: 'POST',
              body: { count, kinds: tf ? ['multiple_choice', 'true_false'] : ['multiple_choice'] },
            }),
          );
          if (r) setList(r.questions);
        }}
      >
        <Busy busy={busy}>Suggest questions</Busy>
      </Button>
      <ErrorText error={error} />
      {list.length > 0 && (
        <ol className="flex flex-col gap-2" aria-label="Suggested questions">
          {list.map((s, i) => (
            <li key={`${s.prompt}-${i}`} className="rounded-md border border-border p-2 text-xs">
              <p className="font-medium">{s.prompt}</p>
              <ul className="mt-1 list-disc pl-4">
                {s.options.map((o) => (
                  <li key={o.label} className={o.correct ? 'font-semibold text-green-800' : ''}>
                    {o.label}
                    {o.correct && <span className="sr-only"> (correct)</span>}
                  </li>
                ))}
              </ul>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => add([s])}>
                Add at {formatDuration(s.time)}
              </Button>
            </li>
          ))}
          <li>
            <Button size="sm" onClick={() => add(list)}>
              Add all
            </Button>
          </li>
        </ol>
      )}
    </Section>
  );
}

function ChaptersSummarySection() {
  const videoId = useEditor((s) => s.videoId);
  const change = useEditor((s) => s.change);
  const [chapters, setChapters] = useState<{ time: number; title: string }[] | null>(null);
  const [summary, setSummary] = useState<{ summary: string; keyPoints: string[] } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const ch = useCall();
  const sm = useCall();
  return (
    <Section title="Chapters & summary">
      <Button
        size="sm"
        variant="outline"
        disabled={ch.busy}
        onClick={async () => {
          const r = await ch.call(() =>
            api<{ chapters: { time: number; title: string }[] }>(
              `/v1/videos/${videoId}/ai/chapters`,
              {
                method: 'POST',
                body: { max: 8 },
              },
            ),
          );
          if (r) setChapters(r.chapters);
        }}
      >
        <Busy busy={ch.busy}>Suggest chapters</Busy>
      </Button>
      <ErrorText error={ch.error} />
      {chapters && (
        <div className="text-xs">
          <ol className="flex flex-col gap-0.5" aria-label="Suggested chapters">
            {chapters.map((c) => (
              <li key={c.time}>
                <span className="font-mono">{formatDuration(c.time)}</span> {c.title}
              </li>
            ))}
          </ol>
          <Button
            size="sm"
            className="mt-2"
            onClick={() => {
              change((d) => ({ ...d, settings: { ...d.settings, chapters } }), 'genie:chapters');
              setChapters(null);
              setSaved('Chapters applied.');
            }}
          >
            Use these chapters
          </Button>
        </div>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={sm.busy}
        onClick={async () => {
          const r = await sm.call(() =>
            api<{ summary: string; keyPoints: string[] }>(`/v1/videos/${videoId}/ai/summary`, {
              method: 'POST',
              body: {},
            }),
          );
          if (r) setSummary(r);
        }}
      >
        <Busy busy={sm.busy}>Summarize</Busy>
      </Button>
      <ErrorText error={sm.error} />
      {summary && (
        <div className="rounded-md bg-muted p-2 text-xs">
          <p>{summary.summary}</p>
          <ul className="mt-1 list-disc pl-4">
            {summary.keyPoints.map((k) => (
              <li key={k}>{k}</li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="outline"
            className="mt-2"
            onClick={async () => {
              await api(`/v1/videos/${videoId}`, {
                method: 'PATCH',
                body: { description: summary.summary },
              });
              setSaved('Saved as the video description.');
            }}
          >
            Save as description
          </Button>
        </div>
      )}
      {saved && (
        <p role="status" className="text-xs text-green-800">
          {saved}
        </p>
      )}
    </Section>
  );
}

function TranslationsSection({ status }: { status: Status }) {
  const videoId = useEditor((s) => s.videoId);
  const [rows, setRows] = useState<Translation[]>([]);
  const [lang, setLang] = useState('es');
  const { busy, error, call } = useCall();
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ translations: Translation[] }>(`/v1/videos/${videoId}/translations`);
    setRows(r.translations);
    if (timer.current) clearTimeout(timer.current);
    if (r.translations.some((t) => t.status === 'queued' || t.status === 'running'))
      timer.current = setTimeout(() => void load(), 3000);
  }, [videoId]);
  useEffect(() => {
    void load().catch(() => undefined);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  const langs = status.languages.filter((l) => l.code !== 'en');
  return (
    <Section title="Translations">
      {status.offline && (
        <p className="text-xs text-muted-foreground">
          Translation needs an AI provider (set ANTHROPIC_API_KEY).
        </p>
      )}
      <SelectField
        label="Language"
        value={lang}
        onChange={setLang}
        options={langs.map((l) => ({ value: l.code, label: l.name }))}
      />
      <Button
        size="sm"
        disabled={busy || status.offline}
        onClick={async () => {
          if (
            await call(() =>
              api(`/v1/videos/${videoId}/translations`, { method: 'POST', body: { lang } }),
            )
          )
            await load();
        }}
      >
        <Busy busy={busy}>Translate captions & text</Busy>
      </Button>
      <ErrorText error={error} />
      {rows.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs" aria-label="Translations">
          {rows.map((t) => (
            <li
              key={t.id}
              className="flex items-center gap-2 rounded-md border border-border p-1.5"
            >
              <span className="flex-1">
                {t.language}{' '}
                <span className="text-muted-foreground">
                  · {t.status}
                  {t.outdated && ' · outdated, translate again to update'}
                </span>
                {t.error && <span className="block text-red-700">{t.error}</span>}
              </span>
              <button
                type="button"
                className="rounded p-1 hover:bg-muted"
                aria-label={`Dub into ${t.language}`}
                title="AI dubbing"
                onClick={async () => {
                  try {
                    await api(`/v1/videos/${videoId}/translations/${t.id}/dub`, {
                      method: 'POST',
                      body: {},
                    });
                  } catch (e) {
                    setNote(errMsg(e, 'Dubbing failed'));
                  }
                  await load();
                }}
              >
                <Wand2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className="rounded p-1 hover:bg-muted"
                aria-label={`Delete ${t.language} translation`}
                onClick={async () => {
                  await api(`/v1/videos/${videoId}/translations/${t.id}`, { method: 'DELETE' });
                  await load();
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {note && (
        <p role="status" className="text-xs text-muted-foreground">
          {note}
        </p>
      )}
      <p className="text-[11px] text-muted-foreground">
        Viewers pick a language from the player menu or with <code>?lang=</code> on the link.
      </p>
    </Section>
  );
}

function ViewerGenieSection() {
  const genie = useEditor((s) => s.doc.settings.genie);
  const change = useEditor((s) => s.change);
  const set = (patch: Partial<typeof genie>) =>
    change(
      (d) => ({ ...d, settings: { ...d.settings, genie: { ...d.settings.genie, ...patch } } }),
      'genie:viewer',
    );
  return (
    <Section title="Viewer questions">
      <Toggle
        label="Let viewers ask Genie about this video"
        checked={genie.enabled}
        onChange={(enabled) => set({ enabled })}
      />
      <TextField
        label="Greeting"
        value={genie.greeting ?? ''}
        onChange={(greeting) => set({ greeting: greeting || undefined })}
        placeholder="Questions about this video? Ask me."
      />
    </Section>
  );
}

export function GeniePanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    api<Status>('/v1/ai/status').then(setStatus, (e) =>
      setError(errMsg(e, 'Genie is unavailable')),
    );
  }, []);
  if (error) return <p className="p-3 text-sm text-red-700">{error}</p>;
  if (!status) return <p className="p-3 text-sm text-muted-foreground">Loading Genie…</p>;
  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="rounded-md bg-muted p-2 text-xs">
        <p className="flex items-center gap-1 font-medium">
          <Sparkles className="h-3.5 w-3.5" aria-hidden /> Genie
        </p>
        <p className="text-slate-700">
          {status.offline
            ? 'Offline mode: suggestions are quoted from the transcript. Set ANTHROPIC_API_KEY for AI-written results.'
            : `Using ${status.model}. Review suggestions before publishing.`}
        </p>
        {status.quota.limit !== null && (
          <p className="text-slate-700">
            {status.quota.used} of {status.quota.limit} requests used this month.
          </p>
        )}
      </div>
      {!status.quota.enabled ? (
        <p className="text-sm">Genie is included in the Pro plan and above.</p>
      ) : (
        <>
          <TranscriptSection onIndexed={() => setTick((n) => n + 1)} />
          <AskSection />
          <QuestionsSection />
          <ChaptersSummarySection />
          <TranslationsSection status={status} />
          <ViewerGenieSection />
        </>
      )}
    </div>
  );
}

const TONES = ['clearer', 'concise', 'friendly', 'formal', 'encouraging'] as const;

/** Inline "rewrite with Genie" helper for a text field. */
export function RewriteControl({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const videoId = useEditor((s) => s.videoId);
  const [tone, setTone] = useState<(typeof TONES)[number]>('clearer');
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const { busy, error, call } = useCall();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <select
          aria-label="Rewrite tone"
          className="h-7 rounded-md border border-border bg-background px-1 text-xs"
          value={tone}
          onChange={(e) => setTone(e.target.value as (typeof TONES)[number])}
        >
          {TONES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || !value.trim()}
          onClick={async () => {
            const r = await call(() =>
              api<{ text: string }>('/v1/ai/rewrite', {
                method: 'POST',
                body: { text: value, tone, videoId },
              }),
            );
            if (r) setSuggestion(r.text);
          }}
        >
          <Busy busy={busy}>Rewrite</Busy>
        </Button>
      </div>
      <ErrorText error={error} />
      {suggestion !== null && (
        <div className="rounded-md bg-muted p-2 text-xs" aria-live="polite">
          <p>{suggestion}</p>
          <div className="mt-1 flex gap-1">
            <Button
              size="sm"
              onClick={() => {
                onChange(suggestion);
                setSuggestion(null);
              }}
            >
              Apply
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSuggestion(null)}>
              Discard
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
