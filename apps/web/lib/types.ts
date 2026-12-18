import type {
  CaptionTrack,
  PlayableSource,
  VideoSourceType,
  VideoStatus,
} from '@clickthrough/shared';

export interface Video {
  id: string;
  publicId: string;
  title: string;
  description: string | null;
  sourceType: VideoSourceType;
  sourceUrl: string | null;
  status: VideoStatus;
  statusMessage: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  thumbnailUrl: string | null;
  spriteUrl: string | null;
  captionTracks: CaptionTrack[];
  playback: PlayableSource | null;
  folder: { id: string; name: string } | null;
  tags: Tag[];
  published: boolean;
  version: number;
  settings: Record<string, unknown>;
  theme: Record<string, unknown>;
  interactionCount?: number;
  viewCount?: number;
  createdAt: string;
  updatedAt: string;
}
export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  videoCount: number;
}
export interface Tag {
  id: string;
  name: string;
  color: string | null;
}
export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null) return '—';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
