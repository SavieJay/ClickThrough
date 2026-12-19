import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { SsoConnection } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { decryptSecret, encryptSecret } from '../lib/crypto';
import { parse } from '../lib/validate';
import { badRequest, notFound } from '../lib/errors';
import { auditActor, createSession, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { assertFeature } from '../services/billing';
import {
  SsoError,
  discoverOidc,
  emailDomain,
  finishOidc,
  finishSaml,
  provisionSsoUser,
  samlMetadata,
  ssoProvider,
  ssoUrls,
  startOidc,
  startSaml,
  type SsoIdentity,
} from '../services/sso';
import { hasFeature } from '../services/entitlements';

const COOKIE = 'ct_sso';
const COOKIE_PATH = '/v1/auth/sso';

async function enabledConnection(id: string) {
  const conn = await prisma().ssoConnection.findUnique({ where: { id } });
  if (!conn || !conn.enabled) throw notFound('SSO connection');
  // SSO is an Enterprise feature: a downgraded workspace stops accepting SSO sign-ins.
  if (!(await hasFeature(conn.workspaceId, 'sso'))) throw notFound('SSO connection');
  return conn;
}

/** Browser-facing failures go back to the login page rather than showing raw JSON. */
function failRedirect(req: FastifyRequest, reply: FastifyReply, err: unknown) {
  const code = err instanceof SsoError ? err.code : 'sso_failed';
  req.log.warn({ err }, 'sso sign-in failed');
  const url = new URL('/login', env().WEB_ORIGIN);
  url.searchParams.set('error', code);
  if (err instanceof SsoError) url.searchParams.set('message', err.message);
  return reply.redirect(url.toString());
}

async function completeLogin(
  req: FastifyRequest,
  reply: FastifyReply,
  conn: SsoConnection,
  identity: SsoIdentity,
) {
  const user = await provisionSsoUser(conn, identity);
  await createSession(reply, req, user.id);
  await audit(
    { workspaceId: conn.workspaceId, actorId: user.id, ip: req.ip },
    'auth.login',
    { type: 'user', id: user.id },
    { method: 'sso', protocol: conn.type, connectionId: conn.id },
  );
  return reply.redirect(`${env().WEB_ORIGIN}/app?workspace=${conn.workspaceId}`);
}

/** Sign-in endpoints (unauthenticated). Mounted at /v1/auth/sso. */
export const ssoAuthRoutes: FastifyPluginAsync = async (app) => {
  const limit = { rateLimit: { max: 30, timeWindow: '1 minute' } };

  // Find the SSO connection for an email (by verified domain) or a workspace slug.
  app.get<{ Querystring: { email?: string; workspace?: string } }>(
    '/discover',
    { config: limit },
    async (req) => {
      const db = prisma();
      let workspaceId: string | undefined;
      if (req.query.email) {
        const domain = emailDomain(req.query.email);
        const d = domain
          ? await db.verifiedDomain.findFirst({ where: { domain, verifiedAt: { not: null } } })
          : null;
        workspaceId = d?.workspaceId;
      } else if (req.query.workspace) {
        const ws = await db.workspace.findUnique({ where: { slug: req.query.workspace } });
        workspaceId = ws?.id;
      }
      const conn = workspaceId
        ? await db.ssoConnection.findUnique({ where: { workspaceId } })
        : null;
      if (!conn?.enabled || !(await hasFeature(conn.workspaceId, 'sso')))
        throw notFound('SSO connection');
      return { connectionId: conn.id, type: conn.type, startUrl: ssoUrls(conn.id).start };
    },
  );

  app.get<{ Params: { id: string } }>('/start/:id', { config: limit }, async (req, reply) => {
    try {
      const conn = await enabledConnection(req.params.id);
      if (conn.type === 'saml') return reply.redirect(await startSaml(conn));
      const { url, cookie } = await startOidc(conn);
      reply.setCookie(COOKIE, cookie, {
        httpOnly: true,
        sameSite: 'lax',
        secure: env().COOKIE_SECURE || env().NODE_ENV === 'production',
        path: COOKIE_PATH,
        maxAge: 600,
      });
      return reply.redirect(url);
    } catch (err) {
      return failRedirect(req, reply, err);
    }
  });

  app.get('/oidc/callback', { config: limit }, async (req, reply) => {
    const cookie = req.cookies[COOKIE] ?? '';
    reply.clearCookie(COOKIE, { path: COOKIE_PATH });
    try {
      const conn = await enabledConnection(cookie.split('.')[0] ?? '');
      if (conn.type !== 'oidc') throw new SsoError('sso_failed', 'Wrong sign-in protocol');
      const current = new URL(req.url, ssoUrls(conn.id).oidcRedirectUri);
      // Match the registered redirect URI exactly, whatever host the request came in on.
      const callback = new URL(ssoUrls(conn.id).oidcRedirectUri);
      callback.search = current.search;
      const identity = await finishOidc(conn, callback, cookie);
      return await completeLogin(req, reply, conn, identity);
    } catch (err) {
      return failRedirect(req, reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/saml/:id/metadata', async (req, reply) => {
    const conn = await prisma().ssoConnection.findUnique({ where: { id: req.params.id } });
    if (!conn || conn.type !== 'saml') throw notFound('SSO connection');
    return reply.type('application/samlmetadata+xml').send(samlMetadata(conn));
  });

  // The IdP posts the response cross-site, so there is no cookie; InResponseTo is checked
  // against request IDs held in Redis instead.
  await app.register(async (acs) => {
    acs.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 512 * 1024 },
      (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
    );
    acs.post<{ Params: { id: string }; Body: { SAMLResponse?: string } }>(
      '/saml/:id/acs',
      { config: { csrf: false, ...limit } },
      async (req, reply) => {
        try {
          const conn = await enabledConnection(req.params.id);
          if (conn.type !== 'saml') throw new SsoError('sso_failed', 'Wrong sign-in protocol');
          const response = req.body?.SAMLResponse;
          if (!response) throw new SsoError('sso_failed', 'Missing SAMLResponse');
          const identity = await finishSaml(conn, response);
          return await completeLogin(req, reply, conn, identity);
        } catch (err) {
          return failRedirect(req, reply, err);
        }
      },
    );
  });
};

// ---------------------------------------------------------------------------------------
// Admin configuration (workspace:update). Mounted at /v1.

const pem = z
  .string()
  .max(20_000)
  .transform((s) => s.trim())
  .refine((s) => /^[A-Za-z0-9+/=\s-]+$/.test(s.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')), {
    message: 'Paste the certificate in PEM or base64 form',
  });

const ssoConfigSchema = z.object({
  type: z.enum(['oidc', 'saml']),
  enabled: z.boolean().default(false),
  enforce: z.boolean().default(false),
  defaultRole: z.enum(['admin', 'editor', 'viewer']).default('viewer'),
  oidc: z
    .object({
      issuer: z.string().url().max(500),
      clientId: z.string().min(1).max(500),
      clientSecret: z.string().min(1).max(2000).optional(),
    })
    .optional(),
  saml: z
    .object({
      entryPoint: z.string().url().max(1000),
      idpIssuer: z.string().max(500).optional(),
      cert: pem,
    })
    .optional(),
});

function dto(conn: SsoConnection | null, id?: string) {
  const urls = ssoUrls(conn?.id ?? id ?? 'pending');
  return {
    connection: conn && {
      id: conn.id,
      type: conn.type,
      enabled: conn.enabled,
      enforce: conn.enforce,
      defaultRole: conn.defaultRole,
      oidc:
        conn.type === 'oidc'
          ? {
              issuer: conn.oidcIssuer,
              clientId: conn.oidcClientId,
              hasClientSecret: Boolean(conn.oidcClientSecretEnc),
            }
          : null,
      saml:
        conn.type === 'saml'
          ? {
              entryPoint: conn.samlEntryPoint,
              idpIssuer: conn.samlIdpIssuer,
              hasCert: Boolean(conn.samlCert),
            }
          : null,
      updatedAt: conn.updatedAt,
    },
    serviceProvider: conn
      ? {
          oidcRedirectUri: urls.oidcRedirectUri,
          samlEntityId: urls.samlEntityId,
          samlAcsUrl: urls.samlAcsUrl,
          samlMetadataUrl: urls.samlMetadataUrl,
          startUrl: urls.start,
        }
      : { oidcRedirectUri: urls.oidcRedirectUri },
  };
}

const normalizeCert = (c: string) =>
  c.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');

export const ssoAdminRoutes: FastifyPluginAsync = async (app) => {
  const manage = { preHandler: requireWorkspace('workspace:update') };

  app.get('/sso', manage, async (req) => {
    const conn = await req.ctx.db.ssoConnection.findFirst({});
    return dto(conn);
  });

  app.put('/sso', manage, async (req) => {
    await assertFeature(req.ctx.workspaceId, 'sso');
    const input = parse(ssoConfigSchema, req.body);
    const db = req.ctx.db;
    const existing = await db.ssoConnection.findFirst({});

    const data: Partial<SsoConnection> = {
      type: input.type,
      enabled: input.enabled,
      enforce: input.enabled && input.enforce,
      defaultRole: input.defaultRole,
    };
    if (input.type === 'oidc') {
      if (!input.oidc) throw badRequest('OIDC settings are required');
      const secret = input.oidc.clientSecret ?? (existing?.oidcClientSecretEnc ? undefined : null);
      if (secret === null) throw badRequest('Client secret is required');
      Object.assign(data, {
        oidcIssuer: input.oidc.issuer.replace(/\/$/, ''),
        oidcClientId: input.oidc.clientId,
        ...(secret ? { oidcClientSecretEnc: encryptSecret(secret, env().MASTER_KEY) } : {}),
        samlEntryPoint: null,
        samlIdpIssuer: null,
        samlCert: null,
      });
    } else {
      if (!input.saml) throw badRequest('SAML settings are required');
      Object.assign(data, {
        samlEntryPoint: input.saml.entryPoint,
        samlIdpIssuer: input.saml.idpIssuer || null,
        samlCert: normalizeCert(input.saml.cert),
        oidcIssuer: null,
        oidcClientId: null,
        oidcClientSecretEnc: null,
      });
    }

    if (data.enabled) {
      const verified = await db.verifiedDomain.count({ where: { verifiedAt: { not: null } } });
      if (!verified) throw badRequest('Verify at least one email domain before enabling SSO');
    }
    if (data.type === 'oidc') {
      // Validate the issuer and credentials shape now rather than at first sign-in.
      const enc = data.oidcClientSecretEnc ?? existing?.oidcClientSecretEnc;
      try {
        await discoverOidc(
          data.oidcIssuer as string,
          data.oidcClientId as string,
          input.oidc?.clientSecret ?? decryptSecret(enc as string, env().MASTER_KEY),
        );
      } catch (err) {
        throw badRequest(
          `Could not read the issuer's OpenID configuration: ${(err as Error).message}`,
        );
      }
    }
    if (data.enforce && !existing?.enforce) {
      // Lockout protection: whoever turns on enforcement must have signed in with this SSO.
      const usedSso =
        existing &&
        req.ctx.actorType === 'user' &&
        (await prisma().oAuthAccount.findFirst({
          where: { userId: req.ctx.actorId, provider: ssoProvider(existing.id) },
        }));
      if (!usedSso || existing.type !== data.type)
        throw badRequest('Sign in once with SSO before requiring it for everyone');
    }

    const conn = existing
      ? await db.ssoConnection.update({ where: { id: existing.id }, data })
      : await db.ssoConnection.create({
          data: { ...(data as SsoConnection), workspaceId: req.ctx.workspaceId },
        });
    await audit(
      auditActor(req),
      existing ? 'sso.update' : 'sso.create',
      { type: 'sso', id: conn.id },
      {
        type: conn.type,
        enabled: conn.enabled,
        enforce: conn.enforce,
        defaultRole: conn.defaultRole,
      },
    );
    return dto(conn);
  });

  app.delete('/sso', manage, async (req, reply) => {
    const conn = await req.ctx.db.ssoConnection.findFirst({});
    if (!conn) throw notFound('SSO connection');
    await req.ctx.db.ssoConnection.delete({ where: { id: conn.id } });
    await audit(auditActor(req), 'sso.delete', { type: 'sso', id: conn.id });
    return reply.code(204).send();
  });
};
