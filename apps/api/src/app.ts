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
import authPlugin from './plugins/auth';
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
import { ConsoleMailer, type Mailer } from './services/mailer';

export interface AppOptions {
  mailer?: Mailer;
  logger?: boolean;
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
            ...(e.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
          },
    trustProxy: true,
    bodyLimit: 1024 * 1024,
    routerOptions: { maxParamLength: 1024 },
    genReqId: () => crypto.randomUUID(),
  });
  const mailer = opts.mailer ?? new ConsoleMailer(app.log);

  await app.register(helmet, {
    // The API serves JSON only; lock everything down.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  });
  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || origin === e.WEB_ORIGIN),
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'content-type',
      'authorization',
      'x-csrf-token',
      'x-workspace-id',
      'idempotency-key',
    ],
    // Browsers need ETag from part uploads to complete a multipart upload.
    exposedHeaders: ['etag'],
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    redis: e.RATE_LIMIT_DISABLED ? undefined : redis(),
    allowList: () => e.RATE_LIMIT_DISABLED,
    nameSpace: 'ct-rl:',
  });
  await app.register(authPlugin);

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
      await v1.register(workspaceRoutes(mailer));
      await v1.register(videoRoutes);
      await v1.register(editorRoutes);
      await v1.register(localUploadRoutes);
      await v1.register(publicRoutes);
      await v1.register(genieRoutes);
      await v1.register(reportRoutes);
    },
    { prefix: '/v1' },
  );

  return app;
}
