import * as oidc from 'openid-client';
import { SAML, ValidateInResponseTo, type CacheProvider, type Profile } from '@node-saml/node-saml';
import type { Role, SsoConnection, User } from '@prisma/client';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { redis } from '../lib/redis';
import { decryptSecret } from '../lib/crypto';
import { HttpError } from '../lib/errors';
import { safeRequest } from '../lib/safe-fetch';

/**
 * Single sign-on for enterprise workspaces (OIDC and SAML 2.0).
 *
 * Security model: a workspace's identity provider may only vouch for email addresses in a
 * domain that workspace has proved it owns (DNS TXT). Without that rule a workspace admin
 * could point SSO at an IdP they control and sign in as anyone. See DECISIONS D49.
 */

export const SSO_PROVIDER_PREFIX = 'sso:';
export const ssoProvider = (connId: string) => `${SSO_PROVIDER_PREFIX}${connId}`;

export class SsoError extends HttpError {
  constructor(code: string, message: string) {
    super(400, code, message);
  }
}

export const ssoUrls = (connId: string) => {
  const api = env().API_ORIGIN;
  return {
    start: `${api}/v1/auth/sso/start/${connId}`,
    oidcRedirectUri: `${api}/v1/auth/sso/oidc/callback`,
    samlEntityId: `${api}/v1/auth/sso/saml/${connId}`,
    samlAcsUrl: `${api}/v1/auth/sso/saml/${connId}/acs`,
    samlMetadataUrl: `${api}/v1/auth/sso/saml/${connId}/metadata`,
  };
};

export const emailDomain = (email: string) => email.toLowerCase().split('@')[1] ?? '';

// ---------------------------------------------------------------------------------------
// OIDC

/** Fetch adapter so every IdP request goes through the SSRF-guarded client. */
const guardedFetch: oidc.CustomFetch = async (url, options) => {
  const method = options.method.toUpperCase();
  if (method !== 'GET' && method !== 'POST' && method !== 'HEAD')
    throw new SsoError('sso_failed', `Unsupported IdP request method ${method}`);
  const body =
    options.body == null
      ? undefined
      : typeof options.body === 'string'
        ? options.body
        : options.body instanceof URLSearchParams
          ? options.body.toString()
          : Buffer.from(options.body as ArrayBuffer).toString();
  const res = await safeRequest(url, {
    method,
    headers: options.headers,
    body,
    maxRedirects: 0,
    timeoutMs: 10_000,
    allowAnyPort: true,
  });
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v != null) headers.set(k, String(v));
  }
  const buf = Buffer.from(await res.body.arrayBuffer());
  const noBody = res.statusCode === 204 || res.statusCode === 304 || method === 'HEAD';
  return new Response(noBody ? null : buf, { status: res.statusCode, headers });
};

const configCache = new Map<string, Promise<oidc.Configuration>>();

/** Discover (and cache) the OIDC configuration for an issuer + client. */
export function discoverOidc(issuer: string, clientId: string, clientSecret: string) {
  const key = `${issuer}\n${clientId}\n${clientSecret}`;
  let p = configCache.get(key);
  if (!p) {
    const url = new URL(issuer);
    const insecure = url.protocol === 'http:';
    if (insecure && env().NODE_ENV === 'production')
      throw new SsoError('sso_config', 'The issuer must use https');
    p = oidc
      .discovery(url, clientId, clientSecret, undefined, {
        [oidc.customFetch]: guardedFetch,
        ...(insecure ? { execute: [oidc.allowInsecureRequests] } : {}),
        timeout: 10,
      })
      .catch((err: unknown) => {
        configCache.delete(key);
        throw err;
      });
    configCache.set(key, p);
    if (configCache.size > 200) configCache.delete(configCache.keys().next().value as string);
  }
  return p;
}

function oidcFor(conn: SsoConnection) {
  if (!conn.oidcIssuer || !conn.oidcClientId || !conn.oidcClientSecretEnc)
    throw new SsoError('sso_config', 'OIDC is not fully configured');
  return discoverOidc(
    conn.oidcIssuer,
    conn.oidcClientId,
    decryptSecret(conn.oidcClientSecretEnc, env().MASTER_KEY),
  );
}

export interface SsoIdentity {
  subject: string;
  email: string;
  name?: string;
}

/** Build the IdP redirect. The returned `state` blob goes in an httpOnly cookie. */
export async function startOidc(conn: SsoConnection) {
  const config = await oidcFor(conn);
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: ssoUrls(conn.id).oidcRedirectUri,
    scope: 'openid email profile',
    response_type: 'code',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  return { url: url.toString(), cookie: [conn.id, state, nonce, verifier].join('.') };
}

export async function finishOidc(conn: SsoConnection, currentUrl: URL, cookie: string) {
  const [connId, state, nonce, verifier] = cookie.split('.');
  if (connId !== conn.id || !state || !nonce || !verifier)
    throw new SsoError('sso_failed', 'Sign-in session expired; please try again');
  const config = await oidcFor(conn);
  let tokens;
  try {
    tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
      pkceCodeVerifier: verifier,
      expectedState: state,
      expectedNonce: nonce,
      idTokenExpected: true,
    });
  } catch (err) {
    throw new SsoError(
      'sso_failed',
      `Identity provider rejected the sign-in: ${(err as Error).message}`,
    );
  }
  const claims = tokens.claims();
  if (!claims) throw new SsoError('sso_failed', 'Identity provider returned no ID token');
  let email = typeof claims.email === 'string' ? claims.email : undefined;
  let verified = claims.email_verified;
  let name = typeof claims.name === 'string' ? claims.name : undefined;
  if (!email) {
    const info = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
    email = info.email;
    verified = info.email_verified;
    name ??= info.name;
  }
  if (!email) throw new SsoError('sso_failed', 'Identity provider did not share an email address');
  if (verified === false) throw new SsoError('sso_failed', 'Email address is not verified');
  return { subject: claims.sub, email: email.toLowerCase(), name } satisfies SsoIdentity;
}

// ---------------------------------------------------------------------------------------
// SAML

/** Request IDs and assertion IDs live in Redis so any API instance can finish a login. */
const samlCache = (): CacheProvider => {
  const r = redis();
  const k = (key: string) => `ct-saml:${key}`;
  const ttl = 10 * 60;
  return {
    async saveAsync(key, value) {
      await r.set(k(key), value, 'EX', ttl);
      return { value, createdAt: Date.now() };
    },
    getAsync: (key) => r.get(k(key)),
    async removeAsync(key) {
      if (!key) return null;
      return r.getdel(k(key));
    },
    consumeAsync: (key) => r.getdel(k(key)),
    async saveIfAbsentAsync(key, value, expiresAtMs) {
      const ms = Math.max(1000, expiresAtMs - Date.now());
      return (await r.set(k(`a:${key}`), value, 'PX', ms, 'NX')) === 'OK';
    },
  };
};

export function samlFor(conn: SsoConnection) {
  if (!conn.samlEntryPoint || !conn.samlCert)
    throw new SsoError('sso_config', 'SAML is not fully configured');
  const urls = ssoUrls(conn.id);
  return new SAML({
    entryPoint: conn.samlEntryPoint,
    issuer: urls.samlEntityId,
    callbackUrl: urls.samlAcsUrl,
    idpCert: conn.samlCert,
    idpIssuer: conn.samlIdpIssuer ?? undefined,
    audience: urls.samlEntityId,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    validateInResponseTo: ValidateInResponseTo.always,
    rejectReplayedAssertions: true,
    requestIdExpirationPeriodMs: 10 * 60 * 1000,
    cacheProvider: samlCache(),
    acceptedClockSkewMs: 60_000,
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    disableRequestedAuthnContext: true,
  });
}

export const samlMetadata = (conn: SsoConnection) =>
  samlFor(conn).generateServiceProviderMetadata(null, null);

export const startSaml = (conn: SsoConnection) => samlFor(conn).getAuthorizeUrlAsync('', {});

const EMAIL_ATTRS = [
  'email',
  'mail',
  'urn:oid:0.9.2342.19200300.100.1.3',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
];
const NAME_ATTRS = [
  'displayName',
  'name',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
  'urn:oid:2.16.840.1.113730.3.1.241',
];

const firstString = (p: Profile, keys: string[]) => {
  for (const key of keys) {
    const v = p[key];
    const s = Array.isArray(v) ? v[0] : v;
    if (typeof s === 'string' && s) return s;
  }
  return undefined;
};

export async function finishSaml(conn: SsoConnection, samlResponse: string) {
  let profile: Profile | null;
  try {
    ({ profile } = await samlFor(conn).validatePostResponseAsync({ SAMLResponse: samlResponse }));
  } catch (err) {
    throw new SsoError(
      'sso_failed',
      `Identity provider response was rejected: ${(err as Error).message}`,
    );
  }
  if (!profile) throw new SsoError('sso_failed', 'Identity provider returned no assertion');
  const email =
    firstString(profile, EMAIL_ATTRS) ??
    (profile.nameID.includes('@') ? profile.nameID : undefined);
  if (!email) throw new SsoError('sso_failed', 'Identity provider did not share an email address');
  return {
    subject: profile.nameID,
    email: email.toLowerCase(),
    name: firstString(profile, NAME_ATTRS),
  } satisfies SsoIdentity;
}

// ---------------------------------------------------------------------------------------
// Provisioning & enforcement

/**
 * Turn an IdP identity into a ClickThrough user with an active membership in the
 * connection's workspace. Creates the user and membership just in time when needed.
 */
export async function provisionSsoUser(conn: SsoConnection, id: SsoIdentity): Promise<User> {
  const db = prisma();
  const domain = emailDomain(id.email);
  const owned = await db.verifiedDomain.findFirst({
    where: { workspaceId: conn.workspaceId, domain, verifiedAt: { not: null } },
  });
  if (!owned)
    throw new SsoError(
      'sso_domain',
      `${domain} is not a verified domain of this workspace, so its identity provider cannot sign you in.`,
    );

  const provider = ssoProvider(conn.id);
  return db.$transaction(async (tx) => {
    const linked = await tx.oAuthAccount.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId: id.subject } },
      include: { user: true },
    });
    let user = linked?.user ?? (await tx.user.findUnique({ where: { email: id.email } }));
    // The IdP is authoritative for its verified domain, but an existing link must match.
    if (linked && linked.user.email !== id.email) {
      const clash = await tx.user.findUnique({ where: { email: id.email } });
      if (clash && clash.id !== linked.user.id)
        throw new SsoError('sso_failed', 'This identity is linked to a different account');
      user = await tx.user.update({ where: { id: linked.user.id }, data: { email: id.email } });
    }
    if (!user) {
      user = await tx.user.create({
        data: { email: id.email, name: id.name ?? null, emailVerified: new Date() },
      });
    }
    if (!user.active) throw new SsoError('sso_inactive', 'This account is deactivated');
    if (!linked) {
      await tx.oAuthAccount.upsert({
        where: { provider_providerAccountId: { provider, providerAccountId: id.subject } },
        create: { userId: user.id, provider, providerAccountId: id.subject },
        update: {},
      });
    }
    const membership = await tx.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: conn.workspaceId, userId: user.id } },
    });
    if (membership && !membership.active)
      throw new SsoError('sso_inactive', 'Your access to this workspace has been removed');
    if (!membership) {
      await tx.membership.create({
        data: {
          workspaceId: conn.workspaceId,
          userId: user.id,
          role: conn.defaultRole === 'owner' ? 'viewer' : conn.defaultRole,
          provisionedBy: 'sso',
        },
      });
    }
    return user;
  });
}

/** The enforced SSO connection that governs this email, if any (owners are exempt). */
export async function enforcedSsoFor(email: string, userId?: string) {
  if (!env().SSO_ENABLED) return null;
  const domain = emailDomain(email);
  if (!domain) return null;
  const domains = await prisma().verifiedDomain.findMany({
    where: { domain, verifiedAt: { not: null } },
    select: { workspaceId: true },
  });
  if (!domains.length) return null;
  const conn = await prisma().ssoConnection.findFirst({
    where: { workspaceId: { in: domains.map((d) => d.workspaceId) }, enabled: true, enforce: true },
  });
  if (!conn) return null;
  if (userId) {
    // Break-glass: owners can always use their password, so a broken IdP can be fixed.
    const m = await prisma().membership.findUnique({
      where: { workspaceId_userId: { workspaceId: conn.workspaceId, userId } },
    });
    if (m?.role === 'owner') return null;
  }
  return conn;
}

/** 403 for password/social sign-in when the user's domain requires SSO. */
export async function assertNotSsoEnforced(email: string, userId?: string) {
  const conn = await enforcedSsoFor(email, userId);
  if (conn)
    throw new HttpError(403, 'sso_required', 'Your organization requires single sign-on.', {
      startUrl: ssoUrls(conn.id).start,
    });
}

export const validRole = (r: Role) => r !== 'owner';
