'use client';

import { useEffect, useRef } from 'react';
import type { PlayerManifest } from '@clickthrough/shared';
import { apiUrl } from '@/lib/api';

export interface PlayerViewProps {
  publicId?: string;
  manifest?: PlayerManifest;
  preview?: boolean;
  embedded?: boolean;
  params?: Record<string, string>;
  viewerToken?: string | null;
  locale?: string | null;
  autoplay?: boolean;
  startAt?: number;
  className?: string;
  onEvent?: (name: string, data: Record<string, unknown>) => void;
}

/** Public player events forwarded to the embedding page (answers carry no answer content). */
const FORWARD = new Set([
  'ready',
  'play',
  'pause',
  'answer',
  'lead',
  'click',
  'branch',
  'complete',
  'error',
]);

/** Mounts the framework-agnostic player SDK. The SDK is loaded lazily to keep pages light. */
export function PlayerView(props: PlayerViewProps) {
  const ref = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let handle: {
      destroy(): void;
      play(): Promise<void>;
      pause(): void;
      seek(t: number): void;
    } | null = null;
    let cancelled = false;
    const p = propsRef.current;
    const parent =
      p.embedded && typeof window !== 'undefined' && window.parent !== window
        ? window.parent
        : null;
    void import('@clickthrough/player').then(async ({ createPlayer }) => {
      if (cancelled) return;
      handle = await createPlayer(el, {
        apiBase: apiUrl(),
        publicId: p.publicId,
        manifest: p.manifest,
        preview: p.preview,
        embedded: p.embedded,
        params: p.params,
        viewerToken: p.viewerToken,
        locale: p.locale,
        autoplay: p.autoplay,
        startAt: p.startAt,
        onEvent: (name, data) => {
          propsRef.current.onEvent?.(name, data);
          if (name === 'ready' && data.title && !p.embedded && !p.preview)
            document.title = String(data.title);
          if (parent && FORWARD.has(name))
            parent.postMessage({ source: 'clickthrough', event: name, data }, '*');
        },
      });
      if (cancelled) handle.destroy();
    });
    // Commands from the embedding page (play/pause/seek) — only from our direct parent.
    const onMessage = (e: MessageEvent) => {
      if (!parent || e.source !== parent || !handle) return;
      const d = e.data as { source?: string; command?: string; value?: unknown };
      if (!d || d.source !== 'clickthrough') return;
      if (d.command === 'play') void handle.play().catch(() => undefined);
      else if (d.command === 'pause') handle.pause();
      else if (d.command === 'seek' && typeof d.value === 'number' && Number.isFinite(d.value))
        handle.seek(d.value);
    };
    window.addEventListener('message', onMessage);
    return () => {
      cancelled = true;
      window.removeEventListener('message', onMessage);
      handle?.destroy();
    };
  }, []);

  return <div ref={ref} className={props.className} data-testid="player" />;
}
