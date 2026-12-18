import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../lib/db';
import { redis } from '../lib/redis';

const healthRoutes: FastifyPluginAsync = async (app) => {
  /** Liveness: the process is up. */
  app.get('/healthz', { logLevel: 'warn' }, async () => ({ status: 'ok' }));

  /** Readiness: dependencies are reachable. */
  app.get('/readyz', { logLevel: 'warn' }, async (_req, reply) => {
    const checks: Record<string, 'ok' | 'fail'> = {};
    await Promise.all([
      prisma().$queryRaw`SELECT 1`.then(() => (checks.db = 'ok')).catch(() => (checks.db = 'fail')),
      redis()
        .ping()
        .then(() => (checks.redis = 'ok'))
        .catch(() => (checks.redis = 'fail')),
    ]);
    const ok = Object.values(checks).every((v) => v === 'ok');
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'degraded', checks });
  });
};

export default healthRoutes;
