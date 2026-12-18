'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Copy,
  Eye,
  LayoutTemplate,
  Pause,
  Play,
  Redo2,
  Share2,
  Undo2,
} from 'lucide-react';
import {
  parseSettings,
  parseTheme,
  type BranchIssue,
  type EdgeInput,
  type Interaction,
  type SceneInput,
} from '@clickthrough/shared';
import type { MediaController } from '@clickthrough/player';
import { api, ApiError } from '@/lib/api';
import { formatDuration, type Video } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useEditor } from '@/components/editor/store';
import { useAutosave } from '@/components/editor/use-autosave';
import { Stage } from '@/components/editor/stage';
import { Timeline } from '@/components/editor/timeline';
import { Palette } from '@/components/editor/palette';
import { Inspector, deleteInteraction, duplicateInteraction } from '@/components/editor/inspector';
import { SettingsPanel } from '@/components/editor/settings-panel';
import { ThemePanel } from '@/components/editor/theme-panel';
import { BranchGraph, BranchingPanel } from '@/components/editor/branching-panel';
import { ShareDialog, TemplatesDialog } from '@/components/editor/share-dialog';
import { PreviewDialog } from '@/components/editor/preview-dialog';
import { GeniePanel } from '@/components/editor/genie-panel';

interface EditorResponse {
  version: number;
  interactions: Interaction[];
  scenes: SceneInput[];
  edges: EdgeInput[];
  settings: unknown;
  theme: unknown;
  branchIssues: BranchIssue[];
}

const SIDE_TABS = ['Add', 'Branching', 'Settings', 'Theme', 'Genie'] as const;

function SaveIndicator() {
  const save = useEditor((s) => s.save);
  const err = useEditor((s) => s.saveError);
  const text = {
    saved: 'All changes saved',
    dirty: 'Unsaved changes',
    saving: 'Saving…',
    error: err ?? 'Save failed',
    conflict: err ?? 'Edited elsewhere',
  }[save];
  return (
    <span
      role="status"
      aria-live="polite"
      className={cn(
        'max-w-72 truncate text-xs',
        save === 'error' || save === 'conflict' ? 'text-red-700' : 'text-muted-foreground',
      )}
      title={text}
    >
      {text}
      {save === 'conflict' && (
        <button type="button" className="ml-2 underline" onClick={() => window.location.reload()}>
          Reload
        </button>
      )}
    </span>
  );
}

function isTyping(el: EventTarget | null) {
  const e = el as HTMLElement | null;
  return !!e && (e.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.tagName));
}

export default function EditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [video, setVideo] = useState<Video | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [side, setSide] = useState<(typeof SIDE_TABS)[number]>('Add');
  const [view, setView] = useState<'video' | 'graph'>('video');
  const [share, setShare] = useState(false);
  const [templates, setTemplates] = useState(false);
  const [preview, setPreview] = useState(false);
  const controller = useRef<MediaController | null>(null);
  const ready = useEditor((s) => s.videoId === id && !!s.doc);
  const playing = useEditor((s) => s.playing);
  const time = useEditor((s) => s.time);
  const duration = useEditor((s) => s.duration);
  const title = useEditor((s) => s.doc?.title ?? '');
  const [notice, setNotice] = useState<string | null>(null);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const { flush } = useAutosave();

  const initFrom = useCallback((v: Video, ed: EditorResponse) => {
    useEditor.getState().init(
      v.id,
      {
        title: v.title,
        interactions: ed.interactions,
        scenes: ed.scenes,
        edges: ed.edges,
        settings: parseSettings(ed.settings),
        theme: parseTheme(ed.theme),
      },
      ed.version,
      v.durationSec ?? 0,
      ed.branchIssues,
    );
  }, []);

  useEffect(() => {
    let live = true;
    Promise.all([api<Video>(`/v1/videos/${id}`), api<EditorResponse>(`/v1/videos/${id}/editor`)])
      .then(([v, ed]) => {
        if (!live) return;
        setVideo(v);
        initFrom(v, ed);
      })
      .catch(
        (e) => live && setError(e instanceof ApiError ? e.message : 'Could not load the editor'),
      );
    return () => {
      live = false;
    };
  }, [id, initFrom]);

  const seek = useCallback((t: number) => {
    const d = useEditor.getState().duration;
    const clamped = Math.max(0, d ? Math.min(t, d) : t);
    controller.current?.seek(clamped);
    useEditor.getState().setTime(clamped);
  }, []);
  const togglePlay = useCallback(() => {
    const c = controller.current;
    if (!c) return;
    if (useEditor.getState().playing) c.pause();
    else void c.play();
  }, []);

  // Keyboard shortcuts (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useEditor.getState();
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        if (isTyping(e.target)) return;
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        if (isTyping(e.target)) return;
        e.preventDefault();
        st.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void flush();
        return;
      }
      if (
        isTyping(e.target) ||
        (e.target as HTMLElement | null)?.closest?.('[role="slider"], .react-flow')
      )
        return;
      const sel = st.selectedId
        ? st.doc.interactions.find((i) => i.id === st.selectedId)
        : undefined;
      if (mod && e.key.toLowerCase() === 'd' && sel) {
        e.preventDefault();
        duplicateInteraction(sel.id);
      } else if (e.key === ' ' && !(e.target as HTMLElement | null)?.closest?.('button')) {
        e.preventDefault();
        togglePlay();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        deleteInteraction(sel.id);
      } else if (e.key === 'Escape') {
        st.select(null);
      } else if (e.key.startsWith('Arrow') && sel) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 0.5;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        st.updateInteraction(
          sel.id,
          { x: Math.round((sel.x + dx) * 10) / 10, y: Math.round((sel.y + dy) * 10) / 10 },
          `nudge:${sel.id}`,
        );
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        if (e.key === 'ArrowLeft') seek(st.time - (e.shiftKey ? 5 : 1));
        if (e.key === 'ArrowRight') seek(st.time + (e.shiftKey ? 5 : 1));
      } else if (e.key.toLowerCase() === 'i' && sel) {
        st.updateInteraction(sel.id, {
          startTime: Math.round(Math.min(st.time, sel.endTime) * 10) / 10,
        });
      } else if (e.key.toLowerCase() === 'o' && sel) {
        st.updateInteraction(sel.id, {
          endTime: Math.round(Math.max(st.time, sel.startTime) * 10) / 10,
        });
      } else if (e.key === '+' || e.key === '=') {
        st.setZoom(st.zoom * 1.25);
      } else if (e.key === '-') {
        st.setZoom(st.zoom / 1.25);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flush, seek, togglePlay]);

  const duplicateVideo = async (asTemplate: boolean) => {
    await flush();
    const copy = await api<Video>(`/v1/videos/${id}/duplicate`, {
      method: 'POST',
      body: { asTemplate },
    });
    if (!asTemplate) router.push(`/app/videos/${copy.id}/edit`);
    else
      setNotice(
        'Saved as a template. It now appears under “Templates” for every video in this workspace.',
      );
  };

  if (error)
    return (
      <div className="p-8">
        <p role="alert" className="text-red-700">
          {error}
        </p>
        <Link href="/app" className="text-sm underline">
          Back to videos
        </Link>
      </div>
    );
  if (!video || !ready)
    return (
      <p role="status" className="p-8">
        Loading editor…
      </p>
    );

  return (
    <div className="flex h-screen flex-col bg-background">
      <header className="flex items-center gap-3 border-b border-border px-3 py-2">
        <Link
          href={`/app/videos/${id}`}
          aria-label="Back to video"
          className="rounded p-1 hover:bg-muted"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
        <SaveIndicator />
        {notice && (
          <span role="status" className="truncate text-xs text-emerald-700">
            {notice}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Undo"
            title="Undo (Ctrl/⌘+Z)"
            disabled={!canUndo}
            onClick={() => useEditor.getState().undo()}
          >
            <Undo2 className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Redo"
            title="Redo (Shift+Ctrl/⌘+Z)"
            disabled={!canRedo}
            onClick={() => useEditor.getState().redo()}
          >
            <Redo2 className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setTemplates(true)}>
            <LayoutTemplate className="h-4 w-4" /> Templates
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void duplicateVideo(false)}>
            <Copy className="h-4 w-4" /> Duplicate
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void duplicateVideo(true)}>
            Save as template
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPreview(true)}
            disabled={video.status !== 'ready'}
          >
            <Eye className="h-4 w-4" /> Preview
          </Button>
          <Button size="sm" onClick={() => setShare(true)}>
            <Share2 className="h-4 w-4" /> {video.published ? 'Share' : 'Publish'}
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside
          className="flex w-72 shrink-0 flex-col border-r border-border"
          aria-label="Editor tools"
        >
          <div
            role="tablist"
            aria-label="Editor tools"
            className="flex border-b border-border px-1"
          >
            {SIDE_TABS.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={side === t}
                className={cn(
                  'flex-1 px-2 py-2 text-xs font-medium',
                  side === t
                    ? 'border-b-2 border-primary'
                    : 'text-muted-foreground hover:text-foreground',
                )}
                onClick={() => {
                  setSide(t);
                  if (t === 'Branching') setView('graph');
                  else if (view === 'graph') setView('video');
                }}
              >
                {t}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-label={side} className="min-h-0 flex-1 overflow-y-auto">
            {side === 'Add' && <Palette />}
            {side === 'Branching' && <BranchingPanel />}
            {side === 'Settings' && <SettingsPanel />}
            {side === 'Theme' && <ThemePanel />}
            {side === 'Genie' && <GeniePanel />}
          </div>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col" aria-label="Canvas">
          <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
            <div
              role="group"
              aria-label="View"
              className="flex rounded-md border border-border p-0.5 text-xs"
            >
              {(['video', 'graph'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  className={cn(
                    'rounded px-2 py-0.5 capitalize',
                    view === v && 'bg-muted font-medium',
                  )}
                  onClick={() => setView(v)}
                >
                  {v === 'graph' ? 'Branch graph' : 'Video'}
                </button>
              ))}
            </div>
            <span className="ml-auto text-[11px] text-muted-foreground">
              Space play · I/O set in/out · ←/→ seek · ⌘D duplicate · Del delete
            </span>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/40 p-4">
            {/* Stage stays mounted so the player keeps its state while viewing the graph. */}
            <div className={cn('w-full max-w-4xl', view !== 'video' && 'hidden')}>
              <Stage
                source={video.playback}
                captions={video.captionTracks}
                poster={video.thumbnailUrl}
                controllerRef={controller}
              />
              <div className="mt-2 flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={playing ? 'Pause' : 'Play'}
                  onClick={togglePlay}
                >
                  {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                </Button>
                <span className="font-mono text-xs tabular-nums">
                  {formatDuration(time)} / {formatDuration(duration)}
                </span>
              </div>
            </div>
            {view === 'graph' && (
              <div className="h-full w-full">
                <BranchGraph />
              </div>
            )}
          </div>
          <Timeline onSeek={seek} />
        </section>

        <aside className="w-80 shrink-0 border-l border-border" aria-label="Inspector">
          <Inspector />
        </aside>
      </div>

      <ShareDialog
        open={share}
        onClose={() => setShare(false)}
        video={video}
        onChanged={(p) => setVideo((v) => (v ? { ...v, ...p } : v))}
        flush={flush}
      />
      <PreviewDialog open={preview} onClose={() => setPreview(false)} videoId={id} flush={flush} />
      <TemplatesDialog
        open={templates}
        onClose={() => setTemplates(false)}
        onApplied={(doc) =>
          initFrom(video, {
            ...(doc as EditorResponse),
            branchIssues: (doc as Partial<EditorResponse>).branchIssues ?? [],
          })
        }
      />
    </div>
  );
}
