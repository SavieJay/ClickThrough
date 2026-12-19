import fp from 'fastify-plugin';
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { ApiKey, AuthSession, Role, User } from '@prisma/client';
import { can, scopesGrant, type Permission } from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { forbidden, unauthorized, badRequest } from '../lib/errors';
import { forWorkspace, type TenantDb } from '../lib/tenant';
import { ipAllowed } from '../lib/ip';

export const SESSION_COOKIE = 'ct_session';
export const CSRF_HEADER = 'x-csrf-token';
export const WORKSPACE_HEADER = 'x-workspace-id';
export const API_KEY_PREFIX = 'ctk_';

export type Principal =
  { kind: 'user'; user: User; session: AuthSession } | { kind: 'api_key'; apiKey: ApiKey };

export interface WorkspaceContext {
  workspaceId: string;
  role: Role | null; // null for API keys
  scopes: string[] | null; // null for users
  actorId: string;
  actorType: 'user' | 'api_key';
  db: TenantDb;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Set false to skip CSRF checks (login/signup, public ingestion). */
    csrf?: boolean;
  }
  interface FastifyRequest {
    principal: Principal | null;
    ctx: WorkspaceContext;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function sessionCookieOptions() {
  const e = env();
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: e.COOKIE_SECURE || e.NODE_ENV === 'production',
    path: '/',
    domain: e.COOKIE_DOMAIN,
    maxAge: e.SESSION_TTL_DAYS * 24 * 60 * 60,
  };
}

export async function createSession(
  reply: FastifyReply,
  req: FastifyRequest,
  userId: string,
): Promise<{ csrfToken: string }> {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  await prisma().authSession.create({
    data: {
      userId,
      tokenHash: sha256(token),
      csrfToken,
      userAgent: req.headers['user-agent']?.slice(0, 500) ?? null,
      ip: req.ip,
      expiresAt: new Date(Date.now() + env().SESSION_TTL_DAYS * 86_400_000),
    },
  });
  reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions());
  return { csrfToken };
}

export async function destroySession(reply: FastifyReply, req: FastifyRequest): Promise<void> {
  if (req.principal?.kind === 'user') {
    await prisma().authSession.deleteMany({ where: { id: req.principal.session.id } });
  }
  reply.clearCookie(SESSION_COOKIE, { path: '/', domain: env().COOKIE_DOMAIN });
}

async function resolveApiKey(raw: string): Promise<ApiKey | null> {
  if (!raw.startsWith(API_KEY_PREFIX)) return null;
  const prefix = raw.slice(0, API_KEY_PREFIX.length + 8);
  const key = await prisma().apiKey.findUnique({ where: { prefix } });
  if (!key || key.revokedAt || (key.expiresAt && key.expiresAt < new Date())) return null;
  if (!safeEqual(key.keyHash, sha256(raw))) return null;
  // Throttle lastUsedAt writes to once a minute.
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
    await prisma().apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  }
  return key;
}

async function resolvePrincipal(req: FastifyRequest): Promise<Principal | null> {
  const authz = req.headers.authorization;
  if (authz?.startsWith('Bearer ')) {
    const apiKey = await resolveApiKey(authz.slice(7).trim());
    if (!apiKey) throw unauthorized('Invalid API key');
    return { kind: 'api_key', apiKey };
  }
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return null;
  const session = await prisma().authSession.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: true },
  });
  if (!session || session.expiresAt < new Date() || !session.user.active) return null;
  if (Date.now() - session.lastSeenAt.getTime() > 5 * 60_000) {
    await prisma().authSession.update({
      where: { id: session.id },
      data: { lastSeenAt: new Date() },
    });
  }
  const { user, ...rest } = session;
  return { kind: 'user', user, session: rest };
}

export default fp(async (app) => {
  app.decorateRequest('principal', null);
  app.decorateRequest('ctx', null as unknown as WorkspaceContext);

  app.addHook('onRequest', async (req) => {
    // SCIM authenticates with its own bearer tokens (routes/scim.ts).
    if (req.url.startsWith('/scim/')) return;
    req.principal = await resolvePrincipal(req);
    // CSRF: cookie-authenticated, state-changing requests must echo the session's CSRF token.
    const csrfExempt = req.routeOptions.config?.csrf === false;
    if (req.principal?.kind === 'user' && !SAFE_METHODS.has(req.method) && !csrfExempt) {
      const sent = req.headers[CSRF_HEADER];
      if (typeof sent !== 'string' || !safeEqual(sent, req.principal.session.csrfToken)) {
        throw forbidden('Missing or invalid CSRF token');
      }
    }
  });
});

export const requireUser: preHandlerHookHandler = async (req) => {
  if (req.principal?.kind !== 'user') throw unauthorized();
};

/**
 * Resolve the workspace for this request and check a permission.
 * Users choose the workspace with the X-Workspace-Id header; API keys are bound to one.
 */
export function requireWorkspace(permission: Permission): preHandlerHookHandler {
  return async (req) => {
    const p = req.principal;
    if (!p) throw unauthorized();

    let workspaceId: string;
    let role: Role | null = null;
    let scopes: string[] | null = null;
    let actorId: string;

    if (p.kind === 'api_key') {
      workspaceId = p.apiKey.workspaceId;
      scopes = p.apiKey.scopes;
      actorId = p.apiKey.id;
      if (!scopesGrant(scopes, permission))
        throw forbidden(`API key lacks a scope for ${permission}`);
    } else {
      const header = req.headers[WORKSPACE_HEADER];
      if (typeof header !== 'string' || !header)
        throw badRequest(`${WORKSPACE_HEADER} header is required`);
      workspaceId = header;
      actorId = p.user.id;
      const membership = await prisma().membership.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: p.user.id } },
      });
      // Non-members get 404-like 403 without revealing whether the workspace exists.
      if (!membership || !membership.active)
        throw forbidden('You are not a member of this workspace');
      role = membership.role;
      if (!can(role, permission)) throw forbidden();
    }

    const ws = await prisma().workspace.findUnique({
      where: { id: workspaceId },
      select: { ipAllowlist: true },
    });
    if (!ws) throw forbidden();
    if (!ipAllowed(req.ip, ws.ipAllowlist)) throw forbidden('Your IP address is not allowed');

    req.ctx = {
      workspaceId,
      role,
      scopes,
      actorId,
      actorType: p.kind === 'api_key' ? 'api_key' : 'user',
      db: forWorkspace(prisma(), workspaceId),
    };
  };
}

export function auditActor(req: FastifyRequest) {
  return {
    workspaceId: req.ctx?.workspaceId ?? null,
    actorId: req.ctx?.actorId ?? (req.principal?.kind === 'user' ? req.principal.user.id : null),
    actorType: req.ctx?.actorType ?? 'user',
    ip: req.ip,
  } as const;
}
