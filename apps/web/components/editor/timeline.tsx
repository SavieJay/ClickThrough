'use client';

import { useMemo, useRef } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { INTERACTION_LABELS, type Interaction } from '@clickthrough/shared';
import { useEditor } from './store';
import { formatDuration } from '@/lib/types';
import { cn } from '@/lib/utils';

const ROW = 28;
const SNAP_PX = 6;
const LABEL_W = 150;

const TYPE_COLORS: Record<string, string> = {
  question: 'bg-indigo-500',
  button: 'bg-emerald-500',
  hotspot: 'bg-amber-500',
  form: 'bg-pink-500',
  text: 'bg-slate-500',
};
function colorFor(type: string) {
  return TYPE_COLORS[type.split('.')[0]!] ?? 'bg-sky-500';
}

function tickStep(zoom: number): number {
  // Aim for a label every ~80px.
  const target = 80 / zoom;
  return [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s >= target) ?? 900;
}

export function Timeline({ onSeek }: { onSeek: (t: number) => void }) {
  const interactions = useEditor((s) => s.doc.interactions);
  const scenes = useEditor((s) => s.doc.scenes);
  const chapters = useEditor((s) => s.doc.settings.chapters);
  const duration = useEditor((s) => s.duration) || 60;
  const time = useEditor((s) => s.time);
  const zoom = useEditor((s) => s.zoom);
  const selectedId = useEditor((s) => s.selectedId);
  const { select, updateInteraction, setZoom } = useEditor.getState();
  const scrollRef = useRef<HTMLDivElement>(null);
  const width = Math.max(duration * zoom, 200);

  const sorted = useMemo(
    () => [...interactions].sort((a, b) => a.startTime - b.startTime || a.order - b.order),
    [interactions],
  );
  const step = tickStep(zoom);

  function timeAt(clientX: number): number {
    const el = scrollRef.current!;
    const x = clientX - el.getBoundingClientRect().left + el.scrollLeft - LABEL_W;
    return Math.max(0, Math.min(duration, x / zoom));
  }

  function scrub(e: React.PointerEvent) {
    e.preventDefault();
    onSeek(timeAt(e.clientX));
    const move = (ev: PointerEvent) => onSeek(timeAt(ev.clientX));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** Snap a time to the playhead, scene/chapter boundaries, or other elements' edges. */
  function snap(t: number, selfId: string): number {
    const st = useEditor.getState();
    const targets = [
      st.time,
      0,
      duration,
      ...st.doc.scenes.flatMap((s) => [s.startTime, s.endTime]),
      ...st.doc.settings.chapters.map((c) => c.time),
    ];
    for (const i of st.doc.interactions) if (i.id !== selfId) targets.push(i.startTime, i.endTime);
    let best = t;
    let bestPx = SNAP_PX;
    for (const target of targets) {
      const px = Math.abs(target - t) * st.zoom;
      if (px < bestPx) {
        best = target;
        bestPx = px;
      }
    }
    return Math.round(best * 100) / 100;
  }

  function dragBar(e: React.PointerEvent, it: Interaction, mode: 'move' | 'start' | 'end') {
    e.preventDefault();
    e.stopPropagation();
    select(it.id);
    const x0 = e.clientX;
    const { startTime: s0, endTime: e0 } = it;
    const len = e0 - s0;
    const key = `bar:${it.id}:${Date.now()}`;
    const move = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / zoom;
      if (mode === 'move') {
        let s = snap(Math.max(0, Math.min(duration - len, s0 + dt)), it.id);
        const endSnap = snap(s + len, it.id);
        if (endSnap !== s + len) s = endSnap - len;
        updateInteraction(it.id, { startTime: Math.max(0, s), endTime: Math.max(0, s) + len }, key);
      } else if (mode === 'start') {
        updateInteraction(
          it.id,
          { startTime: Math.min(snap(Math.max(0, s0 + dt), it.id), e0 - 0.1) },
          key,
        );
      } else {
        updateInteraction(
          it.id,
          { endTime: Math.max(snap(Math.min(duration, e0 + dt), it.id), s0 + 0.1) },
          key,
        );
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  return (
    <div className="flex flex-col rounded-lg border border-border bg-background text-xs">
      <div className="flex items-center justify-between border-b border-border px-2 py-1">
        <span className="font-mono" aria-live="off">
          {formatDuration(time)} / {formatDuration(duration)}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Zoom out"
            className="rounded p-1 hover:bg-muted"
            onClick={() => setZoom(zoom / 1.5)}
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <input
            type="range"
            aria-label="Timeline zoom"
            min={2}
            max={400}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="w-24"
          />
          <button
            type="button"
            aria-label="Zoom in"
            className="rounded p-1 hover:bg-muted"
            onClick={() => setZoom(zoom * 1.5)}
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div ref={scrollRef} className="relative max-h-64 overflow-auto" data-testid="timeline">
        <div style={{ width: width + LABEL_W }} className="relative">
          {/* Ruler */}
          <div className="sticky top-0 z-20 flex h-7 border-b border-border bg-muted">
            <div
              className="sticky left-0 z-10 shrink-0 border-r border-border bg-muted"
              style={{ width: LABEL_W }}
            />
            <div
              className="relative flex-1 cursor-pointer"
              onPointerDown={scrub}
              role="slider"
              aria-label="Playhead"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(time)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') onSeek(time + 1);
                if (e.key === 'ArrowLeft') onSeek(time - 1);
              }}
            >
              {Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step).map(
                (t) => (
                  <span
                    key={t}
                    className="absolute top-0 h-full border-l border-slate-300 pl-1 leading-7 text-slate-600"
                    style={{ left: t * zoom }}
                  >
                    {formatDuration(t)}
                  </span>
                ),
              )}
              {chapters.map((c) => (
                <span
                  key={`c${c.time}`}
                  title={c.title}
                  className="absolute bottom-0 h-2 w-2 -translate-x-1 rotate-45 bg-amber-500"
                  style={{ left: c.time * zoom }}
                />
              ))}
            </div>
          </div>
          {/* Scenes band */}
          {scenes.length > 0 && (
            <div className="flex border-b border-border" style={{ height: 20 }}>
              <div
                className="sticky left-0 z-10 shrink-0 border-r border-border bg-background px-2 leading-5 text-muted-foreground"
                style={{ width: LABEL_W }}
              >
                Scenes
              </div>
              <div className="relative flex-1">
                {scenes.map((s) => (
                  <div
                    key={s.id}
                    className="absolute top-0.5 h-4 truncate rounded bg-violet-200 px-1 text-[10px] leading-4 text-violet-900"
                    style={{
                      left: s.startTime * zoom,
                      width: Math.max(4, (s.endTime - s.startTime) * zoom),
                    }}
                    title={s.name}
                  >
                    {s.name}
                  </div>
                ))}
              </div>
            </div>
          )}
          {/* Tracks */}
          {sorted.length === 0 && (
            <div className="p-4 text-center text-muted-foreground">
              Add an element from the left panel.
            </div>
          )}
          {sorted.map((it) => (
            <div key={it.id} className="flex border-b border-border/60" style={{ height: ROW }}>
              <button
                type="button"
                onClick={() => select(it.id)}
                className={cn(
                  'sticky left-0 z-10 shrink-0 truncate border-r border-border bg-background px-2 text-left',
                  it.id === selectedId && 'font-semibold text-primary',
                )}
                style={{ width: LABEL_W }}
                title={it.title ?? undefined}
              >
                {it.title || INTERACTION_LABELS[it.type]}
              </button>
              <div className="relative flex-1">
                <div
                  data-testid={`bar-${it.id}`}
                  onPointerDown={(e) => dragBar(e, it, 'move')}
                  className={cn(
                    'absolute top-1 flex h-5 cursor-grab items-center rounded text-[10px] text-white',
                    colorFor(it.type),
                    it.id === selectedId && 'ring-2 ring-offset-1 ring-indigo-300',
                  )}
                  style={{
                    left: it.startTime * zoom,
                    width: Math.max(6, (it.endTime - it.startTime) * zoom),
                  }}
                >
                  <span
                    onPointerDown={(e) => dragBar(e, it, 'start')}
                    className="h-full w-1.5 shrink-0 cursor-ew-resize rounded-l bg-black/25"
                    aria-hidden
                  />
                  <span className="flex-1 truncate px-1">
                    {it.pauseVideo ? '⏸ ' : ''}
                    {INTERACTION_LABELS[it.type]}
                  </span>
                  <span
                    onPointerDown={(e) => dragBar(e, it, 'end')}
                    className="h-full w-1.5 shrink-0 cursor-ew-resize rounded-r bg-black/25"
                    aria-hidden
                  />
                </div>
              </div>
            </div>
          ))}
          {/* Playhead */}
          <div
            className="pointer-events-none absolute bottom-0 top-0 z-30 w-px bg-red-500"
            style={{ left: LABEL_W + time * zoom }}
          />
        </div>
      </div>
    </div>
  );
}
