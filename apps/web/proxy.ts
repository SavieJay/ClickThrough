import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp, frameAncestorsFor } from './lib/csp';

/**
 * 1. Player pages (/v/:id, /embed/:id) may be framed only by the domains the video allows.
 *    We look the allowlist up from the API and send a matching frame-ancestors policy.
 * 2. Custom player domains: when APP_HOSTS (the app's own hostnames) is set, any other host
 *    is a workspace's custom domain. There we serve only that workspace's player pages.
 */
// Read at runtime (API_PUBLIC_URL) so one image serves any domain; see lib/api.ts.
const apiOrigin =
  process.env.API_PUBLIC_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';
const apiInternal = process.env.API_INTERNAL_URL ?? apiOrigin;
const appHosts = (process.env.APP_HOSTS ?? '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

interface Policy {
  frameAncestors: string;
  customDomain: string | null;
}
const cache = new Map<string, { at: number; value: Policy }>();

async function policyFor(publicId: string): Promise<Policy> {
  const hit = cache.get(publicId);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  let value: Policy = { frameAncestors: '*', customDomain: null };
  try {
    const res = await fetch(
      `${apiInternal}/v1/public/videos/${encodeURIComponent(publicId)}/embed-policy`,
      { signal: AbortSignal.timeout(1500) },
    );
    if (res.ok) {
      const body = (await res.json()) as {
        frameAncestors: string[] | null;
        customDomain?: string | null;
      };
      value = {
        frameAncestors: frameAncestorsFor(body.frameAncestors),
        customDomain: body.customDomain ?? null,
      };
    }
  } catch {
    // API unreachable: the page can't load the video either, so a permissive header is harmless.
  }
  if (cache.size > 5000) cache.clear();
  cache.set(publicId, { at: Date.now(), value });
  return value;
}

function requestHost(req: NextRequest): string {
  const raw = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '';
  return raw.split(',')[0]!.trim().toLowerCase().replace(/:\d+$/, '');
}

const notFound = () =>
  new NextResponse('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });

/** Per-request nonce; Next.js reads it from the request's CSP header and tags its scripts. */
function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

function withCsp(req: NextRequest, frameAncestors: string) {
  const n = nonce();
  const csp = buildCsp(frameAncestors, {
    apiOrigin,
    dev: process.env.NODE_ENV !== 'production',
    nonce: n,
  });
  const headers = new Headers(req.headers);
  headers.set('content-security-policy', csp);
  headers.set('x-nonce', n);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const host = requestHost(req);
  const customHost = appHosts.length > 0 && !appHosts.includes(host) ? host : null;
  const m = /^\/(v|embed)\/([^/]+)\/?$/.exec(path);

  if (!m) {
    // Health probes and the embed script answer on every host.
    if (path === '/embed.js' || path === '/healthz') return NextResponse.next();
    if (customHost) return notFound(); // no dashboard on custom domains
    // Dashboard, sign-in and other pages may never be framed.
    return withCsp(req, "'none'");
  }

  const id = m[2]!;
  const valid = /^[A-Za-z0-9_-]{4,32}$/.test(id);
  const policy = valid ? await policyFor(id) : { frameAncestors: "'none'", customDomain: null };
  if (customHost && policy.customDomain !== customHost) return notFound();
  return withCsp(req, policy.frameAncestors);
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
