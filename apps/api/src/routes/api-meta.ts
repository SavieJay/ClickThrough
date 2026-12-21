import type { FastifyPluginAsync } from 'fastify';
import { env } from '../lib/env';
import { prisma } from '../lib/db';
import { unauthorized } from '../lib/errors';
import { buildOpenApi } from '../openapi/spec';

let cached: { origin: string; doc: unknown } | null = null;

const apiMetaRoutes: FastifyPluginAsync = async (app) => {
  /** OpenAPI 3.1 description of the public API (no auth). */
  app.get('/openapi.json', async (_req, reply) => {
    if (cached?.origin !== env().API_ORIGIN)
      cached = { origin: env().API_ORIGIN, doc: buildOpenApi(env().API_ORIGIN) };
    return reply.header('cache-control', 'public, max-age=300').send(cached.doc);
  });

  /** Which optional product areas this deployment has switched on (no auth). */
  app.get('/meta/features', async (_req, reply) =>
    reply
      .header('cache-control', 'public, max-age=60')
      .send({ billing: env().BILLING_ENABLED, sso: env().SSO_ENABLED }),
  );

  /** Who am I, for API keys (used by the Zapier app's connection test). */
  app.get('/api-key', async (req) => {
    const p = req.principal;
    if (p?.kind !== 'api_key') throw unauthorized('Use an API key');
    const ws = await prisma().workspace.findUniqueOrThrow({
      where: { id: p.apiKey.workspaceId },
      select: { id: true, name: true },
    });
    return { id: p.apiKey.id, name: p.apiKey.name, scopes: p.apiKey.scopes, workspace: ws };
  });
};

export default apiMetaRoutes;
