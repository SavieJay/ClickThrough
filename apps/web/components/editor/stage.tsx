'use client';

import { useEffect, useRef, useState } from 'react';
import {
  boxAt,
  type Interaction,
  type PlayableSource,
  type CaptionTrack,
} from '@clickthrough/shared';
import { createMediaController, type MediaController } from '@clickthrough/player';
import { useEditor, visibleAt } from './store';
import { ElementPreview } from './element-preview';
import { cn } from '@/lib/utils';

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 10) / 10;

/** Video preview with a draggable/resizable overlay. Geometry is stored in % of the frame. */
export function Stage({
  source,
  captions,
  poster,
  controllerRef,
}: {
  source: PlayableSource | null;
  captions: CaptionTrack[];
  poster: string | null;
  controllerRef: React.MutableRefObject<MediaController | null>;
}) {
  const mediaRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const interactions = useEditor((s) => s.doc.interactions);
  const time = useEditor((s) => s.time);
  const selectedId = useEditor((s) => s.selectedId);
  const select = useEditor((s) => s.select);
  const updateInteraction = useEditor((s) => s.updateInteraction);
  const drawMode = useEditor((s) => s.drawMode);
  const drawColor = useEditor((s) => s.drawColor);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Mount the media controller.
  useEffect(() => {
    if (!source || !mediaRef.current) return;
    let ctl: MediaController | null = null;
    let cancelled = false;
    const st = useEditor.getState;
    void createMediaController(mediaRef.current, source, { captions, poster })
      .then((c) => {
        if (cancelled) return c.destroy();
        ctl = c;
        controllerRef.current = c;
        const syncDuration = () => c.duration && st().setDuration(c.duration);
        c.on('durationchange', syncDuration);
        c.on('ready', syncDuration);
        c.on('timeupdate', () => st().setTime(c.currentTime));
        c.on('seeked', () => st().setTime(c.currentTime));
        c.on('play', () => st().setPlaying(true));
        c.on('pause', () => st().setPlaying(false));
        c.on('ended', () => st().setPlaying(false));
        c.on('error', (e) => setLoadError(e instanceof Error ? e.message : 'Playback error'));
        syncDuration();
      })
      .catch((e: Error) => setLoadError(e.message));
    return () => {
      cancelled = true;
      ctl?.destroy();
      controllerRef.current = null;
    };
  }, [source, captions, poster, controllerRef]);

  function startDrag(e: React.PointerEvent, it: Interaction, handle: Handle) {
    e.preventDefault();
    e.stopPropagation();
    select(it.id);
    const rect = overlayRef.current!.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY };
    const kfs =
      it.type === 'hotspot' ? ((it.config as { keyframes?: { t: number }[] }).keyframes ?? []) : [];
    const origin = kfs.length
      ? boxAt(kfs as never, time, it)
      : { x: it.x, y: it.y, width: it.width, height: it.height };
    const key = `drag:${it.id}:${Date.now()}`;
    const onMove = (ev: PointerEvent) => {
      const dx = ((ev.clientX - start.x) / rect.width) * 100;
      const dy = ((ev.clientY - start.y) / rect.height) * 100;
      let { x, y, width, height } = origin;
      if (handle === 'move') {
        x = clamp(x + dx, -width + 2, 98);
        y = clamp(y + dy, -height + 2, 98);
      } else {
        if (handle.includes('e')) width = clamp(width + dx, 2, 100 - x);
        if (handle.includes('s')) height = clamp(height + dy, 2, 100 - y);
        if (handle.includes('w')) {
          const nx = clamp(x + dx, 0, x + width - 2);
          width += x - nx;
          x = nx;
        }
        if (handle.includes('n')) {
          const ny = clamp(y + dy, 0, y + height - 2);
          height += y - ny;
          y = ny;
        }
      }
      const box = { x: round(x), y: round(y), width: round(width), height: round(height) };
      if (kfs.length) {
        // Hotspots with motion: edit (or insert) the keyframe at the playhead.
        updateInteraction(
          it.id,
          (cur) => {
            const cfg = cur.config as { keyframes: ({ t: number } & typeof box)[] };
            const t = round(time);
            const others = cfg.keyframes.filter((k) => Math.abs(k.t - t) > 0.05);
            return {
              ...cur,
              config: {
                ...cfg,
                keyframes: [...others, { t, ...box }].sort((a, b) => a.t - b.t),
              } as never,
            };
          },
          key,
        );
      } else updateInteraction(it.id, box, key);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  /** Freehand stroke inside a drawing element; points are in the element's 0–100 viewBox. */
  function startStroke(e: React.PointerEvent<HTMLDivElement>, it: Interaction) {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const pt = (ev: { clientX: number; clientY: number }) =>
      `${round(clamp(((ev.clientX - rect.left) / rect.width) * 100, 0, 100))} ${round(clamp(((ev.clientY - rect.top) / rect.height) * 100, 0, 100))}`;
    let d = `M${pt(e)}`;
    const key = `stroke:${it.id}:${Date.now()}`;
    const startLen = ((it.config as { paths: unknown[] }).paths ?? []).length;
    const push = () =>
      updateInteraction(
        it.id,
        (cur) => {
          const cfg = cur.config as { paths: { d: string; stroke: string; width: number }[] };
          const paths = cfg.paths.slice(0, startLen);
          return {
            ...cur,
            config: {
              ...cfg,
              viewBox: '0 0 100 100',
              paths: [...paths, { d, stroke: drawColor, width: 1.5 }].slice(-200),
            } as never,
          };
        },
        key,
      );
    const onMove = (ev: PointerEvent) => {
      d += ` L${pt(ev)}`;
      push();
    };
    push();
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  const visible = interactions
    .filter((i) => visibleAt(i, time))
    .sort((a, b) => a.zIndex - b.zIndex);

  return (
    <div
      className="relative aspect-video w-full overflow-hidden rounded-lg bg-black"
      data-testid="stage"
    >
      <div ref={mediaRef} className="absolute inset-0" />
      {!source && (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">
          Video is still processing
        </div>
      )}
      {loadError && (
        <div className="absolute left-2 top-2 rounded bg-red-600 px-2 py-1 text-xs text-white">
          {loadError}
        </div>
      )}
      <div
        ref={overlayRef}
        className="absolute inset-0"
        onPointerDown={(e) => {
          if (e.target === overlayRef.current) select(null);
        }}
        role="group"
        aria-label="Elements on the video"
      >
        {visible.map((it) => {
          const kfs =
            it.type === 'hotspot' ? ((it.config as { keyframes?: never[] }).keyframes ?? []) : [];
          const b = boxAt(kfs, time, it, (it.config as { easing?: 'linear' }).easing);
          const selected = it.id === selectedId;
          return (
            <div
              key={it.id}
              role="button"
              tabIndex={0}
              aria-label={`${it.title ?? it.type} element`}
              aria-pressed={selected}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') select(it.id);
              }}
              onPointerDown={(e) =>
                selected && drawMode && it.type === 'drawing'
                  ? startStroke(e, it)
                  : startDrag(e, it, 'move')
              }
              className={cn(
                'absolute select-none',
                selected && drawMode && it.type === 'drawing' ? 'cursor-crosshair' : 'cursor-move',
                selected
                  ? 'outline outline-2 outline-offset-1 outline-indigo-400'
                  : 'hover:outline hover:outline-1 hover:outline-white/70',
              )}
              style={{
                left: `${b.x}%`,
                top: `${b.y}%`,
                width: `${b.width}%`,
                height: `${b.height}%`,
                zIndex: it.zIndex,
              }}
            >
              <ElementPreview it={it} />
              {selected &&
                (['nw', 'ne', 'sw', 'se'] as const).map((h) => (
                  <span
                    key={h}
                    onPointerDown={(e) => startDrag(e, it, h)}
                    aria-hidden
                    className="absolute h-3 w-3 rounded-sm border border-indigo-500 bg-white"
                    style={{
                      cursor: `${h}-resize`,
                      left: h.includes('w') ? -6 : undefined,
                      right: h.includes('e') ? -6 : undefined,
                      top: h.includes('n') ? -6 : undefined,
                      bottom: h.includes('s') ? -6 : undefined,
                    }}
                  />
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
