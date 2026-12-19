import { createHash } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { randomToken, safeEqual } from '../lib/crypto';
import { badRequest, notFound } from '../lib/errors';
import { createSession } from '../plugins/auth';
import { createWorkspace } from '../services/workspaces';
import { audit } from '../services/audit';
import { enforcedSsoFor } from '../services/sso';

interface OAuthProvider {
  id: 'google' | 'microsoft';
  authorizeUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
  scope: string;
  clientId?: string;
  clientSecret?: string;
}

export function oauthProviders(): Record<string, OAuthProvider> {
  const e = env();
  return {
    google: {
      id: 'google',
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      userInfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
      scope: 'openid email profile',
      clientId: e.GOOGLE_CLIENT_ID,
      clientSecret: e.GOOGLE_CLIENT_SECRET,
    },
    microsoft: {
      id: 'microsoft',
      authorizeUrl: `https://login.microsoftonline.com/${e.MICROSOFT_TENANT}/oauth2/v2.0/authorize`,
      tokenUrl: `https://login.microsoftonline.com/${e.MICROSOFT_TENANT}/oauth2/v2.0/token`,
      userInfoUrl: 'https://graph.microsoft.com/oidc/userinfo',
      scope: 'openid email profile',
      clientId: e.MICROSOFT_CLIENT_ID,
      clientSecret: e.MICROSOFT_CLIENT_SECRET,
    },
  };
}

const userInfoSchema = z.object({
  sub: z.string(),
  email: z.string().email(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
  picture: z.string().url().optional(),
});

const STATE_COOKIE = 'ct_oauth';

const oauthRoutes: FastifyPluginAsync = async (app) => {
  const callbackUrl = (provider: string) =>
    `${env().API_ORIGIN}/v1/auth/oauth/${provider}/callback`;

  app.get('/providers', async () => {
    return Object.values(oauthProviders())
      .filter((p) => p.clientId && p.clientSecret)
      .map((p) => p.id);
  });

  app.get<{ Params: { provider: string } }>('/:provider', async (req, reply) => {
    const p = oauthProviders()[req.params.provider];
    if (!p?.clientId) throw notFound('OAuth provider');
    const state = randomToken(16);
    const verifier = randomToken(32);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    reply.setCookie(STATE_COOKIE, `${state}.${verifier}`, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env().NODE_ENV === 'production',
      path: '/v1/auth/oauth',
      maxAge: 600,
    });
    const url = new URL(p.authorizeUrl);
    url.search = new URLSearchParams({
      client_id: p.clientId,
      redirect_uri: callbackUrl(p.id),
      response_type: 'code',
      scope: p.scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return reply.redirect(url.toString());
  });

  app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string } }>(
    '/:provider/callback',
    async (req, reply) => {
      const p = oauthProviders()[req.params.provider];
      if (!p?.clientId || !p.clientSecret) throw notFound('OAuth provider');
      const [state, verifier] = (req.cookies[STATE_COOKIE] ?? '').split('.');
      reply.clearCookie(STATE_COOKIE, { path: '/v1/auth/oauth' });
      if (
        !state ||
        !verifier ||
        !req.query.state ||
        !safeEqual(state, req.query.state) ||
        !req.query.code
      ) {
        throw badRequest('Invalid OAuth state');
      }
      const tokenRes = await fetch(p.tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: req.query.code,
          redirect_uri: callbackUrl(p.id),
          client_id: p.clientId,
          client_secret: p.clientSecret,
          code_verifier: verifier,
        }),
      });
      if (!tokenRes.ok) throw badRequest('OAuth token exchange failed');
      const { access_token } = (await tokenRes.json()) as { access_token: string };
      const infoRes = await fetch(p.userInfoUrl, {
        headers: { authorization: `Bearer ${access_token}` },
      });
      const info = userInfoSchema.parse(await infoRes.json());
      if (info.email_verified === false) throw badRequest('Email address is not verified');

      const known = await prisma().user.findUnique({ where: { email: info.email.toLowerCase() } });
      if (await enforcedSsoFor(info.email, known?.id)) {
        return reply.redirect(`${env().WEB_ORIGIN}/login?error=sso_required`);
      }
      const user = await linkOAuthUser(p.id, info);
      await createSession(reply, req, user.id);
      await audit({ actorId: user.id, ip: req.ip }, 'auth.login', null, { provider: p.id });
      return reply.redirect(`${env().WEB_ORIGIN}/app`);
    },
  );
};

/** Find or create the user for an OAuth identity, linking by verified email. */
export async function linkOAuthUser(
  provider: string,
  info: { sub: string; email: string; name?: string; picture?: string },
) {
  const db = prisma();
  const existing = await db.oAuthAccount.findUnique({
    where: { provider_providerAccountId: { provider, providerAccountId: info.sub } },
    include: { user: true },
  });
  if (existing) return existing.user;
  const email = info.email.toLowerCase();
  return db.$transaction(async (tx) => {
    let user = await tx.user.findUnique({ where: { email } });
    if (!user) {
      user = await tx.user.create({
        data: {
          email,
          name: info.name ?? null,
          avatarUrl: info.picture ?? null,
          emailVerified: new Date(),
        },
      });
      await createWorkspace(user.id, `${(info.name ?? email).split(/[ @]/)[0]}'s workspace`, tx);
    }
    await tx.oAuthAccount.create({
      data: { userId: user.id, provider, providerAccountId: info.sub },
    });
    return user;
  });
}

export default oauthRoutes;
