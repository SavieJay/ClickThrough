import { hmacSha256, safeEqual } from './crypto';
import { env } from './env';

/**
 * Signed media URLs. The signature covers the video id and expiry and sits in the
 * path, so relative URIs inside HLS playlists (segments, variant playlists)
 * inherit it with no playlist rewriting:
 *
 *   /media/{videoId}/{exp}/{sig}/hls/master.m3u8
 *   /media/{videoId}/{exp}/{sig}/hls/720p/seg_0001.ts
 *
 * Expiry is rounded to the hour so URLs are stable (CDN-cacheable) within a window.
 */
function mediaKey(): string {
  return hmacSha256(env().MASTER_KEY, 'media-url-signing');
}

function sign(videoId: string, exp: number): string {
  return hmacSha256(mediaKey(), `${videoId}:${exp}`).slice(0, 32);
}

export function signedMediaBase(videoId: string, ttlSec = env().MEDIA_URL_TTL_SEC): string {
  const exp = Math.ceil((Date.now() / 1000 + ttlSec) / 3600) * 3600;
  return `${env().API_ORIGIN}/media/${videoId}/${exp}/${sign(videoId, exp)}/`;
}

export function signedMediaUrl(videoId: string, relPath: string | null | undefined): string | null {
  if (!relPath) return null;
  if (/^https?:\/\//.test(relPath)) return relPath; // already absolute (external thumbnail etc.)
  // `@{otherVideoId}/path` points at another video's files (duplicates share media).
  const shared = /^@([A-Za-z0-9_-]+)\/(.+)$/.exec(relPath);
  if (shared) return signedMediaBase(shared[1]!) + shared[2]!;
  return signedMediaBase(videoId) + relPath.replace(/^\/+/, '');
}

export function verifyMediaSignature(videoId: string, exp: string, sig: string): boolean {
  const n = Number(exp);
  if (!Number.isInteger(n) || n < Date.now() / 1000) return false;
  return safeEqual(sig, sign(videoId, n));
}
