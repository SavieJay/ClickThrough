import type { FastifyPluginAsync } from 'fastify';
import type { Integration } from '@prisma/client';
import { z } from 'zod';
import { INTEGRATION_PROVIDERS, updateIntegrationSchema } from '@clickthrough/shared';
import { parse } from '../lib/validate';
import { notFound } from '../lib/errors';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import {
  adapterFor,
  openCredentials,
  providerMeta,
  sealCredentials,
} from '../services/integrations';
import { assertFeature } from '../services/billing';

const connectSchema = z.object({
  credentials: z.record(z.unknown()).optional(),
  config: z.record(z.unknown()).optional(),
});

/** Never includes credentials. `account` is a display label stored next to the settings. */
function integrationDTO(i: Integration) {
  const { account, ...config } = (i.config ?? {}) as Record<string, unknown>;
  return {
    id: i.id,
    provider: i.provider,
    active: i.active,
    status: i.status,
    lastError: i.lastError,
    lastSyncAt: i.lastSyncAt,
    account: typeof account === 'string' ? account : null,
    config,
    createdAt: i.createdAt,
  };
}

const integrationRoutes: FastifyPluginAsync = async (app) => {
  const manage = { preHandler: requireWorkspace('integration:manage') };

  app.get('/integrations', manage, async (req) => {
    const [rows, zapierHooks] = await Promise.all([
      req.ctx.db.integration.findMany(),
      req.ctx.db.webhook.count({ where: { source: 'zapier' } }),
    ]);
    return {
      integrations: INTEGRATION_PROVIDERS.map((p) => {
        const row = rows.find((r) => r.provider === p.id);
        return {
          ...p,
          connection: row ? integrationDTO(row) : null,
          ...(p.id === 'zapier' ? { zapierHooks } : {}),
        };
      }),
    };
  });

  /** Connect, or update credentials / settings. Credentials are checked with the provider. */
  app.put<{ Params: { provider: string } }>('/integrations/:provider', manage, async (req) => {
    const adapter = adapterFor(req.params.provider);
    await assertFeature(req.ctx.workspaceId, 'integrations');
    const input = parse(connectSchema, req.body);
    const existing = await req.ctx.db.integration.findFirst({ where: { provider: adapter.id } });
    const prev = (existing?.config ?? {}) as Record<string, unknown>;
    const config = adapter.parseConfig(input.config ?? prev);
    let credentialsEnc = existing?.credentialsEnc ?? null;
    let account = typeof prev.account === 'string' ? prev.account : null;
    if (input.credentials || !existing) {
      const creds = adapter.parseCredentials(input.credentials ?? {});
      account = (await adapter.connect(creds, config)).account;
      credentialsEnc = sealCredentials(creds);
    } else {
      adapter.parseCredentials(openCredentials(existing));
    }
    const data = {
      credentialsEnc,
      config: { ...(config as object), account } as object,
      active: true,
      status: 'connected',
      lastError: null,
    };
    const row = existing
      ? await req.ctx.db.integration.update({ where: { id: existing.id }, data })
      : await req.ctx.db.integration.create({
          data: { ...data, provider: adapter.id, workspaceId: req.ctx.workspaceId },
        });
    await audit(
      auditActor(req),
      existing ? 'integration.update' : 'integration.connect',
      { type: 'integration', id: row.id },
      { provider: adapter.id, credentialsChanged: Boolean(input.credentials) },
    );
    return integrationDTO(row);
  });

  app.patch<{ Params: { provider: string } }>('/integrations/:provider', manage, async (req) => {
    const adapter = adapterFor(req.params.provider);
    const input = parse(updateIntegrationSchema, req.body);
    const row = await req.ctx.db.integration.findFirst({ where: { provider: adapter.id } });
    if (!row) throw notFound('Integration');
    const prev = (row.config ?? {}) as Record<string, unknown>;
    const updated = await req.ctx.db.integration.update({
      where: { id: row.id },
      data: {
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.active ? { status: 'connected', lastError: null } : {}),
        ...(input.config
          ? {
              config: {
                ...(adapter.parseConfig(input.config) as object),
                account: prev.account ?? null,
              },
            }
          : {}),
      },
    });
    await audit(
      auditActor(req),
      'integration.update',
      { type: 'integration', id: row.id },
      Object.keys(input),
    );
    return integrationDTO(updated);
  });

  app.delete<{ Params: { provider: string } }>(
    '/integrations/:provider',
    manage,
    async (req, reply) => {
      providerMeta(req.params.provider);
      const row = await req.ctx.db.integration.findFirst({
        where: { provider: req.params.provider },
      });
      if (!row) throw notFound('Integration');
      await req.ctx.db.integration.delete({ where: { id: row.id } });
      await audit(
        auditActor(req),
        'integration.disconnect',
        { type: 'integration', id: row.id },
        { provider: row.provider },
      );
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { provider: string } }>('/integrations/:provider/logs', manage, async (req) => {
    providerMeta(req.params.provider);
    const row = await req.ctx.db.integration.findFirst({
      where: { provider: req.params.provider },
    });
    if (!row) return { logs: [] };
    const logs = await req.ctx.db.integrationLog.findMany({
      where: { integrationId: row.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { logs };
  });
};

export default integrationRoutes;
