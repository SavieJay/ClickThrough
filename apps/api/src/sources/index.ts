import type { Video } from '@prisma/client';
import type { PlayableSource, VideoSourceType } from '@clickthrough/shared';
import { env } from '../lib/env';
import { signedMediaUrl } from '../lib/media-url';

export interface SourceMetadata {
  title?: string;
  durationSec?: number;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
}

export type Fetcher = typeof fetch;

/**
 * Each video source implements this adapter. Server-side adapters resolve
 * metadata and the playable source; the player package has the matching
 * client-side bindings (play/pause/seek/time events) per `PlayableSource.kind`.
 */
export interface VideoSourceAdapter {
  readonly type: VideoSourceType;
  getMetadata(ref: string, fetcher?: Fetcher): Promise<SourceMetadata>;
  getPlayableSource(
    video: Pick<Video, 'id' | 'sourceRef' | 'sourceUrl' | 'hlsManifestUrl' | 'settings'>,
  ): PlayableSource | null;
}

async function oembed(endpoint: string, fetcher: Fetcher): Promise<Record<string, unknown>> {
  const res = await fetcher(endpoint, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`oEmbed request failed (${res.status})`);
  return (await res.json()) as Record<string, unknown>;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/** Parse an ISO-8601 duration such as PT1H2M3S. */
export function parseIsoDuration(iso: string): number | undefined {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (!m) return undefined;
  const [, d, h, mi, s] = m;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(mi ?? 0) * 60 + Number(s ?? 0);
}

export const youtubeAdapter: VideoSourceAdapter = {
  type: 'youtube',
  async getMetadata(ref, fetcher = fetch) {
    const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(ref)}`;
    const data = await oembed(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
      fetcher,
    );
    const meta: SourceMetadata = {
      title: str(data.title),
      thumbnailUrl: `https://i.ytimg.com/vi/${ref}/hqdefault.jpg`,
      width: num(data.width),
      height: num(data.height),
    };
    // oEmbed has no duration; use the Data API when a key is configured.
    const key = env().YOUTUBE_API_KEY;
    if (key) {
      const res = await fetcher(
        `https://www.googleapis.com/youtube/v3/videos?part=contentDetails&id=${encodeURIComponent(ref)}&key=${encodeURIComponent(key)}`,
      );
      if (res.ok) {
        const body = (await res.json()) as { items?: { contentDetails?: { duration?: string } }[] };
        const iso = body.items?.[0]?.contentDetails?.duration;
        if (iso) meta.durationSec = parseIsoDuration(iso);
      }
    }
    return meta;
  },
  getPlayableSource: (v) => (v.sourceRef ? { kind: 'youtube', videoId: v.sourceRef } : null),
};

export const vimeoAdapter: VideoSourceAdapter = {
  type: 'vimeo',
  async getMetadata(ref, fetcher = fetch) {
    const [id, hash] = ref.split(':');
    const page = `https://vimeo.com/${id}${hash ? `/${hash}` : ''}`;
    const data = await oembed(
      `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(page)}`,
      fetcher,
    );
    return {
      title: str(data.title),
      durationSec: num(data.duration),
      thumbnailUrl: str(data.thumbnail_url),
      width: num(data.width),
      height: num(data.height),
    };
  },
  getPlayableSource: (v) => {
    if (!v.sourceRef) return null;
    const [videoId, hash] = v.sourceRef.split(':') as [string, string | undefined];
    return { kind: 'vimeo', videoId, ...(hash ? { hash } : {}) };
  },
};

export const wistiaAdapter: VideoSourceAdapter = {
  type: 'wistia',
  async getMetadata(ref, fetcher = fetch) {
    const media = `https://home.wistia.com/medias/${encodeURIComponent(ref)}`;
    const data = await oembed(
      `https://fast.wistia.com/oembed?url=${encodeURIComponent(media)}`,
      fetcher,
    );
    return {
      title: str(data.title),
      durationSec: num(data.duration),
      thumbnailUrl: str(data.thumbnail_url),
      width: num(data.width),
      height: num(data.height),
    };
  },
  getPlayableSource: (v) => (v.sourceRef ? { kind: 'wistia', mediaId: v.sourceRef } : null),
};

/** Uploaded, S3 and URL imports are transcoded to HLS by the worker (or play a remote HLS URL directly). */
export const hostedAdapter = (type: 'upload' | 's3' | 'url'): VideoSourceAdapter => ({
  type,
  async getMetadata() {
    return {}; // filled in by ffprobe in the worker
  },
  getPlayableSource: (v) => {
    if (v.hlsManifestUrl) {
      const url = signedMediaUrl(v.id, v.hlsManifestUrl);
      return url ? { kind: 'hls', url } : null;
    }
    // Remote HLS imports play from their origin.
    if (type === 'url' && v.sourceUrl?.toLowerCase().split('?')[0]!.endsWith('.m3u8')) {
      return { kind: 'hls', url: v.sourceUrl };
    }
    return null;
  },
});

export const ADAPTERS: Record<VideoSourceType, VideoSourceAdapter> = {
  upload: hostedAdapter('upload'),
  s3: hostedAdapter('s3'),
  url: hostedAdapter('url'),
  youtube: youtubeAdapter,
  vimeo: vimeoAdapter,
  wistia: wistiaAdapter,
};

export function adapterFor(type: VideoSourceType): VideoSourceAdapter {
  return ADAPTERS[type];
}
