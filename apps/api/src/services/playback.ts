import { applyTranslation, type TranslationStrings } from '../ai/genie';
import type { Video } from '@prisma/client';
import {
  parseSettings,
  parseTheme,
  sessionScore,
  stripAnswerKeys,
  type CaptionTrack,
  type ManifestViewer,
  type PlayerManifest,
} from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { forWorkspace } from '../lib/tenant';
import { HttpError, notFound } from '../lib/errors';
import { signedMediaUrl } from '../lib/media-url';
import { verifyVideoAccessToken } from '../lib/tokens';
import { adapterFor } from '../sources';
import { loadEditorDoc } from './editor';
import { hasFeature } from './entitlements';

/** A published, non-deleted video by its public id (no tenant context yet: public route). */
export async function findPublishedVideo(publicId: string): Promise<Video> {
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(publicId)) throw notFound('Video');
  const v = await prisma().video.findFirst({
    where: { publicId, deletedAt: null, published: true },
  });
  if (!v || v.status !== 'ready') throw notFound('Video');
  return v;
}

function rawSettings(v: Video): Record<string, unknown> {
  return (v.settings as Record<string, unknown>) ?? {};
}

/** Expiry and password checks shared by every public endpoint. */
export function assertViewable(v: Video, accessToken?: unknown) {
  const s = parseSettings(v.settings);
  if (s.expiresAt && new Date(s.expiresAt).getTime() < Date.now())
    throw new HttpError(410, 'expired', 'This video is no longer available');
  if (rawSettings(v).passwordHash && !verifyVideoAccessToken(v.id, accessToken))
    throw new HttpError(401, 'password_required', 'This video is password protected', {
      title: v.title,
    });
}

export function toManifestViewer(viewer: {
  id: string;
  name: string | null;
  email: string | null;
  attributes: unknown;
}): ManifestViewer {
  return {
    id: viewer.id,
    name: viewer.name,
    email: viewer.email,
    attributes: (viewer.attributes as Record<string, unknown>) ?? {},
  };
}

export async function buildManifest(
  v: Video,
  viewer: ManifestViewer | null,
  opts: { lang?: string | null; stripKeys?: boolean } = {},
): Promise<PlayerManifest> {
  const db = forWorkspace(prisma(), v.workspaceId);
  const [doc, ws, whiteLabel, genieAi, translations] = await Promise.all([
    loadEditorDoc(db, v.id),
    prisma().workspace.findUniqueOrThrow({ where: { id: v.workspaceId } }),
    hasFeature(v.workspaceId, 'white_label'),
    hasFeature(v.workspaceId, 'genie_ai'),
    db.videoTranslation.findMany({
      where: { videoId: v.id, status: 'ready' },
      orderBy: { lang: 'asc' },
    }),
  ]);
  const own = (Array.isArray(v.captionTracks) ? v.captionTracks : []) as unknown as CaptionTrack[];
  const captions: CaptionTrack[] = [
    ...own,
    ...translations
      .filter((t) => t.captionsPath)
      .map((t) => ({
        lang: t.lang,
        label: languageName(t.lang),
        url: t.captionsPath!,
        kind: 'subtitles' as const,
      })),
  ];
  const playback = adapterFor(v.sourceType).getPlayableSource(v);
  if (!playback) throw notFound('Video');
  const { domainWhitelist: _d, ...baseSettings } = parseSettings(v.settings);
  // Overlay a ready translation when the viewer asked for its language.
  const wanted = opts.lang?.toLowerCase();
  const tr =
    wanted &&
    (translations.find((t) => t.lang.toLowerCase() === wanted) ??
      translations.find((t) => t.lang.slice(0, 2) === wanted.slice(0, 2)));
  const applied = tr
    ? applyTranslation(tr.strings as unknown as TranslationStrings, doc.interactions, baseSettings)
    : { interactions: doc.interactions, settings: baseSettings };
  const settings = applied.settings;
  const strip = opts.stripKeys ?? true;
  const interactions = await resolveVideoLinks(db, applied.interactions);
  const assistantButton = interactions.some((it) => {
    const t = (it.config as { action?: { type?: string } }).action?.type;
    return t === 'genie' || t === 'ask_ai';
  });
  const theme = parseTheme(v.theme);
  return {
    video: {
      id: v.id,
      publicId: v.publicId,
      title: v.title,
      durationSec: v.durationSec,
      playback,
      captions: captions.map((c) => ({ ...c, url: signedMediaUrl(v.id, c.url) ?? c.url })),
      poster: signedMediaUrl(v.id, v.thumbnailUrl),
      sprite: signedMediaUrl(v.id, v.spriteUrl),
    },
    interactions: strip ? interactions.map(stripAnswerKeys) : interactions,
    scenes: doc.scenes,
    edges: doc.edges,
    settings: { ...settings, passwordProtected: !!rawSettings(v).passwordHash },
    theme: { ...theme, hideBranding: theme.hideBranding && whiteLabel },
    workspace: { name: ws.name, hideBranding: theme.hideBranding && whiteLabel },
    viewer,
    hasTranscript: captions.length > 0,
    lang: tr ? tr.lang : null,
    translations: translations.map((t) => ({ lang: t.lang, label: languageName(t.lang) })),
    genie: {
      // Also available when a button opens the assistant, even if the control bar doesn't.
      enabled: (settings.genie.enabled || assistantButton) && genieAi && own.length > 0,
      greeting: settings.genie.greeting ?? null,
    },
  };
}

/**
 * Give "switch to another video" actions the target's public id, or drop the target when it is
 * not published (the player then treats the button as unavailable).
 */
async function resolveVideoLinks(
  db: ReturnType<typeof forWorkspace>,
  interactions: PlayerManifest['interactions'],
): Promise<PlayerManifest['interactions']> {
  type Switch = { type: 'switch_video'; videoId: string; publicId?: string };
  const ids = new Set<string>();
  for (const it of interactions) {
    const a = (it.config as { action?: Switch }).action;
    if (a?.type === 'switch_video') ids.add(a.videoId);
  }
  if (!ids.size) return interactions;
  const rows = await db.video.findMany({
    where: { id: { in: [...ids] }, published: true, deletedAt: null, status: 'ready' },
    select: { id: true, publicId: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r.publicId]));
  return interactions.map((it) => {
    const a = (it.config as { action?: Switch }).action;
    if (a?.type !== 'switch_video') return it;
    const { publicId: _p, ...rest } = a;
    const publicId = byId.get(a.videoId);
    return {
      ...it,
      config: { ...it.config, action: publicId ? { ...rest, publicId } : rest },
    } as typeof it;
  });
}

function languageName(lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}

/** Recompute a session's score from the latest attempt per question. */
export async function rescoreSession(workspaceId: string, sessionId: string, videoId: string) {
  const db = forWorkspace(prisma(), workspaceId);
  const [video, doc, responses] = await Promise.all([
    db.video.findUniqueOrThrow({ where: { id: videoId } }),
    loadEditorDoc(db, videoId),
    db.response.findMany({ where: { sessionId }, orderBy: { attemptNo: 'asc' } }),
  ]);
  const latest = new Map<string, { isCorrect: boolean | null; score: number | null }>();
  for (const r of responses)
    latest.set(r.interactionId, { isCorrect: r.isCorrect, score: r.score });
  const result = sessionScore(doc.interactions, latest, parseSettings(video.settings).passingScore);
  await db.viewSession.update({
    where: { id: sessionId },
    data: { score: result.score, maxScore: result.maxScore, passed: result.passed },
  });
  return result;
}

/** Coarse device info from the User-Agent (no fingerprinting). */
export function parseDevice(ua: string | undefined) {
  const s = ua ?? '';
  const type = /iPad|Tablet/i.test(s)
    ? 'tablet'
    : /Mobi|Android|iPhone/i.test(s)
      ? 'mobile'
      : 'desktop';
  const os = /Windows/i.test(s)
    ? 'Windows'
    : /Android/i.test(s)
      ? 'Android'
      : /iPhone|iPad|iOS/i.test(s)
        ? 'iOS'
        : /Mac OS X/i.test(s)
          ? 'macOS'
          : /Linux/i.test(s)
            ? 'Linux'
            : 'Other';
  const browser = /Edg\//.test(s)
    ? 'Edge'
    : /Firefox\//.test(s)
      ? 'Firefox'
      : /Chrome\//.test(s)
        ? 'Chrome'
        : /Safari\//.test(s)
          ? 'Safari'
          : 'Other';
  return { type, os, browser };
}
