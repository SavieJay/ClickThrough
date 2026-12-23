import { createRequire } from 'node:module';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { env } from './lib/env';
import { redis } from './lib/redis';
import { HttpError } from './lib/errors';
import { TenantViolationError } from './lib/tenant';
import authPlugin, { API_KEY_PREFIX } from './plugins/auth';
import idempotencyPlugin from './plugins/idempotency';
import healthRoutes from './routes/health';
import authRoutes from './routes/auth';
import oauthRoutes from './routes/oauth';
import workspaceRoutes from './routes/workspaces';
import videoRoutes from './routes/videos';
import editorRoutes from './routes/editor';
import mediaRoutes, { localUploadRoutes } from './routes/media';
import publicRoutes from './routes/public';
import genieRoutes from './routes/genie';
import reportRoutes from './routes/reports';
import webhookRoutes from './routes/webhooks';
import apiMetaRoutes from './routes/api-meta';
import zapierRoutes from './routes/zapier';
import integrationRoutes from './routes/integrations';
import lmsRoutes from './routes/lms';
import billingRoutes from './routes/billing';
import domainRoutes from './routes/domains';
import securityRoutes from './routes/security';
import { scimRoutes, scimTokenRoutes } from './routes/scim';
import { workspaceForDomain } from './services/custom-domains';
import { ssoAdminRoutes, ssoAuthRoutes } from './routes/sso';
import { createMailer, type Mailer } from './services/mailer';

export interface AppOptions {
  mailer?: Mailer;
  logger?: boolean;
}

/**
 * Pretty logs are for local development. pino-pretty is a dev dependency, so the production
 * images (also used by docker-compose.yml in development mode) fall back to JSON logs.
 */
function prettyLogsAvailable(): boolean {
  try {
    createRequire(import.meta.url).resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

export async function buildApp(opts: AppOptions = {}): Promise<FastifyInstance> {
  const e = env();
  const app = Fastify({
    logger:
      opts.logger === false
        ? false
        : {
            level: e.LOG_LEVEL,
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["x-csrf-token"]',
            ],
            ...(e.NODE_ENV === 'development' && prettyLogsAvailable()
              ? { transport: { target: 'pino-pretty' } }
              : {}),
          },
    // A hop count, never `true`: trusting every hop would let clients forge their IP.
    trustProxy: (_addr: string, hop: number) => hop < e.TRUST_PROXY_HOPS,
    bodyLimit: 1024 * 1024,
    routerOptions: { maxParamLength: 1024 },
    genReqId: () => crypto.randomUUID(),
  });
  const mailer = opts.mailer ?? createMailer(app.log);

  await app.register(helmet, {
    // The API serves JSON only; lock everything down.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });
  const corsBase = {
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'content-type',
      'authorization',
      'x-csrf-token',
      'x-workspace-id',
      'idempotency-key',
    ],
    // Browsers need ETag from part uploads to complete a multipart upload.
    exposedHeaders: [
      'etag',
      'idempotent-replayed',
      'x-ratelimit-limit',
      'x-ratelimit-remaining',
      'x-ratelimit-reset',
      'retry-after',
    ],
  };
  // The app origin gets credentialed CORS everywhere. A verified custom player domain gets
  // uncredentialed CORS on public (viewer) routes only.
  await app.register(cors, {
    delegator: (req, cb) => {
      const origin = req.headers.origin;
      if (!origin || origin === e.WEB_ORIGIN)
        return cb(null, { ...corsBase, origin: true, credentials: true });
      let host: string | null;
      try {
        const u = new URL(origin);
        host = u.protocol === 'https:' ? u.hostname : null;
      } catch {
        host = null;
      }
      if (!host || !req.url?.startsWith('/v1/public/'))
        return cb(null, { ...corsBase, origin: false });
      workspaceForDomain(host).then(
        (ws) => cb(null, { ...corsBase, origin: Boolean(ws), credentials: false }),
        () => cb(null, { ...corsBase, origin: false }),
      );
    },
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    timeWindow: '1 minute',
    redis: e.RATE_LIMIT_DISABLED ? undefined : redis(),
    allowList: () => e.RATE_LIMIT_DISABLED,
    nameSpace: 'ct-rl:',
    // API keys get their own bucket (by key prefix); browsers and viewers are limited per IP.
    keyGenerator: (req) => {
      const authz = req.headers.authorization;
      if (authz?.startsWith(`Bearer ${API_KEY_PREFIX}`))
        return `key:${authz.slice(7, 7 + API_KEY_PREFIX.length + 8)}`;
      return req.ip;
    },
    max: (_req, key) => (key.startsWith('key:') ? e.API_KEY_RATE_LIMIT : 600),
  });
  await app.register(authPlugin);
  await app.register(idempotencyPlugin);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply
        .code(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: { code: 'bad_request', message: 'Validation failed', details: err.issues },
      });
    }
    if (err instanceof TenantViolationError) {
      req.log.error({ err }, 'tenant violation');
      return reply.code(403).send({ error: { code: 'forbidden', message: 'Forbidden' } });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2025')
        return reply.code(404).send({ error: { code: 'not_found', message: 'Not found' } });
      if (err.code === 'P2002')
        return reply.code(409).send({ error: { code: 'conflict', message: 'Already exists' } });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'unhandled error');
    return reply.code(status).send({
      error: {
        code: status === 429 ? 'rate_limited' : status >= 500 ? 'internal' : 'error',
        message: status >= 500 ? 'Internal server error' : (err as Error).message,
      },
    });
  });

  await app.register(healthRoutes);
  await app.register(mediaRoutes);
  await app.register(
    async (v1) => {
      await v1.register(authRoutes, { prefix: '/auth' });
      await v1.register(oauthRoutes, { prefix: '/auth/oauth' });
      if (e.SSO_ENABLED) await v1.register(ssoAuthRoutes, { prefix: '/auth/sso' });
      await v1.register(workspaceRoutes(mailer));
      await v1.register(videoRoutes);
      await v1.register(editorRoutes);
      await v1.register(localUploadRoutes);
      await v1.register(publicRoutes);
      await v1.register(genieRoutes);
      await v1.register(reportRoutes);
      await v1.register(webhookRoutes);
      await v1.register(apiMetaRoutes);
      await v1.register(zapierRoutes);
      await v1.register(integrationRoutes);
      await v1.register(lmsRoutes);
      // Feature flags (D57): billing and SSO routes exist only when switched on.
      if (e.BILLING_ENABLED) await v1.register(billingRoutes(mailer));
      if (e.SSO_ENABLED) {
        await v1.register(domainRoutes);
        await v1.register(ssoAdminRoutes);
      }
      await v1.register(securityRoutes);
      if (e.SSO_ENABLED) await v1.register(scimTokenRoutes);
    },
    { prefix: '/v1' },
  );
  if (e.SSO_ENABLED) await app.register(scimRoutes, { prefix: '/scim/v2' });

  return app;
}
