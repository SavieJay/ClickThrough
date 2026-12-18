import type { Folder, Tag, Video, VideoTag } from '@prisma/client';
import type { CaptionTrack, PlayableSource } from '@clickthrough/shared';
import { adapterFor } from '../sources';
import { signedMediaUrl } from '../lib/media-url';
import { publicSettings } from './editor';

type VideoWithRelations = Video & {
  tags?: (VideoTag & { tag: Tag })[];
  folder?: Folder | null;
  _count?: { interactions?: number; sessions?: number };
};

export interface VideoDTO {
  id: string;
  publicId: string;
  title: string;
  description: string | null;
  sourceType: Video['sourceType'];
  sourceUrl: string | null;
  status: Video['status'];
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
  tags: { id: string; name: string; color: string | null }[];
  published: boolean;
  publishedAt: Date | null;
  version: number;
  isTemplate: boolean;
  settings: unknown;
  theme: unknown;
  interactionCount?: number;
  viewCount?: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Shape a video for API responses: signs media URLs and resolves the playable source. */
export function toVideoDTO(v: VideoWithRelations): VideoDTO {
  const captions = (Array.isArray(v.captionTracks)
    ? v.captionTracks
    : []) as unknown as CaptionTrack[];
  return {
    id: v.id,
    publicId: v.publicId,
    title: v.title,
    description: v.description,
    sourceType: v.sourceType,
    sourceUrl: v.sourceUrl,
    status: v.status,
    statusMessage: v.statusMessage,
    durationSec: v.durationSec,
    width: v.width,
    height: v.height,
    sizeBytes: v.sizeBytes === null ? null : Number(v.sizeBytes),
    thumbnailUrl: signedMediaUrl(v.id, v.thumbnailUrl),
    spriteUrl: signedMediaUrl(v.id, v.spriteUrl),
    captionTracks: captions.map((c) => ({ ...c, url: signedMediaUrl(v.id, c.url) ?? c.url })),
    playback: v.status === 'ready' ? adapterFor(v.sourceType).getPlayableSource(v) : null,
    folder: v.folder ? { id: v.folder.id, name: v.folder.name } : null,
    tags: (v.tags ?? []).map((t) => ({ id: t.tag.id, name: t.tag.name, color: t.tag.color })),
    published: v.published,
    publishedAt: v.publishedAt,
    version: v.version,
    isTemplate: v.isTemplate,
    settings: publicSettings(v.settings),
    theme: v.theme,
    interactionCount: v._count?.interactions,
    viewCount: v._count?.sessions,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}
