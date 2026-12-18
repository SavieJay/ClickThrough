import { env } from './env';
import { hmacSha256, safeEqual } from './crypto';

/**
 * Small HMAC-signed bearer tokens for anonymous viewers. They carry no secrets,
 * only an id (and an expiry), and are verified in constant time.
 */
function sign(kind: string, payload: string): string {
  return hmacSha256(env().MASTER_KEY, `${kind}:${payload}`).slice(0, 32);
}

export function sessionToken(sessionId: string): string {
  return `${sessionId}.${sign('session', sessionId)}`;
}
export function verifySessionToken(token: unknown): string | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const i = token.lastIndexOf('.');
  if (i < 1) return null;
  const id = token.slice(0, i);
  return safeEqual(token.slice(i + 1), sign('session', id)) ? id : null;
}

/** Proof that the viewer entered the video password; valid for `ttlSec`. */
export function videoAccessToken(videoId: string, ttlSec = 12 * 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `${exp}.${sign('video-access', `${videoId}:${exp}`)}`;
}
export function verifyVideoAccessToken(videoId: string, token: unknown): boolean {
  if (typeof token !== 'string' || token.length > 100) return false;
  const [exp, sig] = token.split('.');
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, sign('video-access', `${videoId}:${exp}`));
}

/** Personalized-link token (`?vt=`): identifies a pre-created viewer. Does not expire. */
export function viewerLinkToken(viewerId: string): string {
  return `${viewerId}.${hmacSha256(env().MASTER_KEY, `viewer-link:${viewerId}`).slice(0, 24)}`;
}
export function verifyViewerLinkToken(token: unknown): string | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const [id, sig] = token.split('.');
  if (!id || !sig) return null;
  return safeEqual(sig, hmacSha256(env().MASTER_KEY, `viewer-link:${id}`).slice(0, 24)) ? id : null;
}
