export const VIDEO_SOURCE_TYPES = ['upload', 'youtube', 'vimeo', 'wistia', 's3', 'url'] as const;
export type VideoSourceType = (typeof VIDEO_SOURCE_TYPES)[number];
export const VIDEO_STATUSES = ['draft', 'uploading', 'processing', 'ready', 'failed'] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

/** What the player needs to start playback. */
export type PlayableSource =
  | { kind: 'hls'; url: string }
  | { kind: 'mp4'; url: string }
  | { kind: 'youtube'; videoId: string }
  | { kind: 'vimeo'; videoId: string; hash?: string }
  | { kind: 'wistia'; mediaId: string };

export interface CaptionTrack {
  lang: string;
  label: string;
  url: string; // storage-relative path in DB; absolute signed URL in API responses
  kind: 'captions' | 'subtitles';
}

export const ALLOWED_UPLOAD_TYPES: Record<string, string[]> = {
  'video/mp4': ['.mp4', '.m4v'],
  'video/quicktime': ['.mov'],
  'video/webm': ['.webm'],
  'video/x-matroska': ['.mkv'],
  'video/x-msvideo': ['.avi'],
};

export type ParsedVideoUrl =
  | { type: 'youtube'; ref: string }
  | { type: 'vimeo'; ref: string; hash?: string }
  | { type: 'wistia'; ref: string }
  | { type: 's3'; ref: string }
  | { type: 'url'; ref: string; format: 'hls' | 'file' };

/** Detect which source adapter handles a URL. Returns null for unsupported input. */
export function parseVideoUrl(input: string): ParsedVideoUrl | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\.|^m\./, '');

  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    return id && /^[\w-]{11}$/.test(id) ? { type: 'youtube', ref: id } : null;
  }
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const v = url.searchParams.get('v');
    const m = /^\/(?:embed|shorts|live|v)\/([\w-]{11})/.exec(url.pathname);
    const id = v ?? m?.[1];
    return id && /^[\w-]{11}$/.test(id) ? { type: 'youtube', ref: id } : null;
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = /\/(?:video\/)?(\d+)(?:\/([0-9a-f]+))?/.exec(url.pathname);
    if (!m?.[1]) return null;
    const hash = m[2] ?? url.searchParams.get('h') ?? undefined;
    return { type: 'vimeo', ref: m[1], ...(hash ? { hash } : {}) };
  }
  if (host.endsWith('wistia.com') || host.endsWith('wistia.net') || host === 'wi.st') {
    const m = /\/(?:medias|embed\/iframe|embed\/medias)\/([a-z0-9]+)/i.exec(url.pathname);
    const id = m?.[1] ?? url.searchParams.get('wvideo');
    return id ? { type: 'wistia', ref: id } : null;
  }
  const isHls = url.pathname.toLowerCase().endsWith('.m3u8');
  if (!isHls && /(^|\.)s3[.-]([a-z0-9-]+\.)?amazonaws\.com$/.test(host)) {
    return { type: 's3', ref: url.toString() };
  }
  return { type: 'url', ref: url.toString(), format: isHls ? 'hls' : 'file' };
}
