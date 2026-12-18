'use client';

import { useEffect, useRef } from 'react';
import type { PlayableSource } from '@clickthrough/shared';

/** Minimal preview player for the library. The interactive player lives in @clickthrough/player. */
export function Preview({ source, title }: { source: PlayableSource; title: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || (source.kind !== 'hls' && source.kind !== 'mp4')) return;
    if (source.kind === 'mp4' || el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = source.url;
      return;
    }
    let destroy = () => {};
    void import('hls.js').then(({ default: Hls }) => {
      if (!Hls.isSupported()) return;
      const hls = new Hls();
      hls.loadSource(source.url);
      hls.attachMedia(el);
      destroy = () => hls.destroy();
    });
    return () => destroy();
  }, [source]);

  if (source.kind === 'youtube')
    return (
      <iframe
        title={title}
        className="aspect-video w-full"
        src={`https://www.youtube-nocookie.com/embed/${source.videoId}`}
        allow="fullscreen"
      />
    );
  if (source.kind === 'vimeo')
    return (
      <iframe
        title={title}
        className="aspect-video w-full"
        src={`https://player.vimeo.com/video/${source.videoId}${source.hash ? `?h=${source.hash}` : ''}`}
        allow="fullscreen"
      />
    );
  if (source.kind === 'wistia')
    return (
      <iframe
        title={title}
        className="aspect-video w-full"
        src={`https://fast.wistia.net/embed/iframe/${source.mediaId}`}
        allow="fullscreen"
      />
    );
  return <video ref={ref} controls className="aspect-video w-full bg-black" aria-label={title} />;
}
