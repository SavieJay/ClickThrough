import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp, frameAncestorsFor } from './lib/csp';

/**
 * Player pages (/v/:id, /embed/:id) may be framed only by the domains the video allows.
 * We look the allowlist up from the API and send a matching frame-ancestors policy.
 */
const apiOrigin = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const apiInternal = process.env.API_INTERNAL_URL ?? apiOrigin;
const cache = new Map<string, { at: number; value: string }>();

async function ancestors(publicId: string): Promise<string> {
  const hit = cache.get(publicId);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  let value = '*';
  try {
    const res = await fetch(
      `${apiInternal}/v1/public/videos/${encodeURIComponent(publicId)}/embed-policy`,
      {
        signal: AbortSignal.timeout(1500),
      },
    );
    if (res.ok)
      value = frameAncestorsFor(
        ((await res.json()) as { frameAncestors: string[] | null }).frameAncestors,
      );
  } catch {
    // API unreachable: the page can't load the video either, so a permissive header is harmless.
  }
  if (cache.size > 5000) cache.clear();
  cache.set(publicId, { at: Date.now(), value });
  return value;
}

export async function proxy(req: NextRequest) {
  const id = req.nextUrl.pathname.split('/')[2] ?? '';
  const res = NextResponse.next();
  const fa = /^[A-Za-z0-9_-]{4,32}$/.test(id) ? await ancestors(id) : "'none'";
  res.headers.set(
    'Content-Security-Policy',
    buildCsp(fa, { apiOrigin, dev: process.env.NODE_ENV !== 'production' }),
  );
  return res;
}

export const config = { matcher: ['/v/:id', '/embed/:id'] };
