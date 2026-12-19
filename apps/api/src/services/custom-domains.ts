import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { hasFeature } from './entitlements';

/**
 * Custom player domains (e.g. videos.acme.com). A workspace proves ownership with a DNS TXT
 * record and points a CNAME at our web host; the edge (Caddy on-demand TLS) asks
 * `/v1/public/custom-domains/check` before issuing a certificate. Only player pages are served
 * on a custom domain, and only for that workspace's videos.
 */

const TTL = 60_000;
const cache = new Map<string, { at: number; workspaceId: string | null }>();

/** The workspace a verified, entitled custom domain belongs to (cached for a minute). */
export async function workspaceForDomain(domain: string): Promise<string | null> {
  const key = domain.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.workspaceId;
  const ws = await prisma().workspace.findFirst({
    where: { customDomain: key, customDomainVerifiedAt: { not: null } },
    select: { id: true },
  });
  const workspaceId = ws && (await hasFeature(ws.id, 'custom_domain')) ? ws.id : null;
  if (cache.size > 5000) cache.clear();
  cache.set(key, { at: Date.now(), workspaceId });
  return workspaceId;
}

export function forgetDomain(domain: string | null | undefined) {
  if (domain) cache.delete(domain.toLowerCase());
}

/** Origin for share links: the workspace's custom domain when it is live, else the app. */
export async function shareOrigin(workspaceId: string): Promise<string> {
  const ws = await prisma().workspace.findUnique({
    where: { id: workspaceId },
    select: { customDomain: true, customDomainVerifiedAt: true },
  });
  if (
    ws?.customDomain &&
    ws.customDomainVerifiedAt &&
    (await hasFeature(workspaceId, 'custom_domain'))
  )
    return `https://${ws.customDomain}`;
  return env().WEB_ORIGIN;
}

/** Hostnames that must never be claimed as a custom domain. */
export function reservedHost(domain: string): boolean {
  const e = env();
  const hosts = [e.WEB_ORIGIN, e.API_ORIGIN].map((o) => new URL(o).hostname.toLowerCase());
  return hosts.some((h) => domain === h || domain.endsWith(`.${h}`));
}

export const cnameTarget = () =>
  process.env.CUSTOM_DOMAIN_TARGET || new URL(env().WEB_ORIGIN).hostname;
