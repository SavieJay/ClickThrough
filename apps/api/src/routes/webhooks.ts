import type { FastifyPluginAsync } from 'fastify';
import type { Webhook } from '@prisma/client';
import {
  createWebhookSchema,
  listDeliveriesSchema,
  updateWebhookSchema,
  WEBHOOK_EVENT_DESCRIPTIONS,
  WEBHOOK_EVENTS,
} from '@clickthrough/shared';
import { parse } from '../lib/validate';
import type { TenantDb } from '../lib/tenant';
import { notFound } from '../lib/errors';
import { validateUrl } from '../lib/safe-fetch';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { newSecret, replay, sealSecret, sendTest } from '../services/webhooks';
import { SAMPLE_EVENTS } from '../services/event-samples';
import { assertFeature } from '../services/billing';

export const webhookDTO = (w: Webhook) => ({
  id: w.id,
  url: w.url,
  description: w.description,
  events: w.events,
  source: w.source,
  active: w.active,
  disabledReason: w.disabledReason,
  createdAt: w.createdAt,
  updatedAt: w.updatedAt,
});

const webhookRoutes: FastifyPluginAsync = async (app) => {
  const manage = { preHandler: requireWorkspace('webhook:manage') };

  app.get('/webhook-events', manage, async () => ({
    events: WEBHOOK_EVENTS.map((type) => ({
      type,
      description: WEBHOOK_EVENT_DESCRIPTIONS[type],
      sample: SAMPLE_EVENTS[type],
    })),
  }));

  app.get('/webhooks', manage, async (req) => {
    const hooks = await req.ctx.db.webhook.findMany({ orderBy: { createdAt: 'desc' } });
    const stats = await req.ctx.db.webhookDelivery.groupBy({
      by: ['webhookId', 'status'],
      where: { createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
      _count: true,
    });
    return {
      webhooks: hooks.map((h) => ({
        ...webhookDTO(h),
        last7Days: Object.fromEntries(
          stats.filter((s) => s.webhookId === h.id).map((s) => [s.status, s._count]),
        ),
      })),
    };
  });

  app.post('/webhooks', manage, async (req, reply) => {
    const input = parse(createWebhookSchema, req.body);
    await assertFeature(req.ctx.workspaceId, 'integrations');
    await validateUrl(input.url); // SSRF: public hosts only
    const secret = newSecret();
    const hook = await req.ctx.db.webhook.create({
      data: {
        workspaceId: req.ctx.workspaceId,
        url: input.url,
        description: input.description ?? null,
        events: input.events,
        active: input.active,
        secretEnc: sealSecret(secret),
        createdById: req.ctx.actorType === 'user' ? req.ctx.actorId : null,
      },
    });
    await audit(
      auditActor(req),
      'webhook.create',
      { type: 'webhook', id: hook.id },
      { events: input.events },
    );
    // The signing secret is shown once.
    return reply.code(201).send({ ...webhookDTO(hook), secret });
  });

  const find = async (db: TenantDb, id: string) => {
    const h = await db.webhook.findFirst({ where: { id } });
    if (!h) throw notFound('Webhook');
    return h;
  };

  app.get<{ Params: { id: string } }>('/webhooks/:id', manage, async (req) =>
    webhookDTO(await find(req.ctx.db, req.params.id)),
  );

  app.patch<{ Params: { id: string } }>('/webhooks/:id', manage, async (req) => {
    const input = parse(updateWebhookSchema, req.body);
    const h = await find(req.ctx.db, req.params.id);
    if (input.url) await validateUrl(input.url);
    const reactivated = input.active === true && !h.active;
    const updated = await req.ctx.db.webhook.update({
      where: { id: h.id },
      data: {
        ...input,
        ...(reactivated ? { failureStreak: 0, disabledReason: null } : {}),
      },
    });
    await audit(
      auditActor(req),
      'webhook.update',
      { type: 'webhook', id: h.id },
      Object.keys(input),
    );
    return webhookDTO(updated);
  });

  app.delete<{ Params: { id: string } }>('/webhooks/:id', manage, async (req, reply) => {
    const h = await find(req.ctx.db, req.params.id);
    await req.ctx.db.webhook.delete({ where: { id: h.id } });
    await audit(auditActor(req), 'webhook.delete', { type: 'webhook', id: h.id });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/webhooks/:id/rotate-secret', manage, async (req) => {
    const h = await find(req.ctx.db, req.params.id);
    const secret = newSecret();
    await req.ctx.db.webhook.update({
      where: { id: h.id },
      data: { secretEnc: sealSecret(secret) },
    });
    await audit(auditActor(req), 'webhook.rotate_secret', { type: 'webhook', id: h.id });
    return { secret };
  });

  app.post<{ Params: { id: string } }>('/webhooks/:id/test', manage, async (req, reply) => {
    const h = await find(req.ctx.db, req.params.id);
    const d = await sendTest(h);
    return reply.code(202).send({ deliveryId: d.id });
  });

  app.get<{ Params: { id: string } }>('/webhooks/:id/deliveries', manage, async (req) => {
    const q = parse(listDeliveriesSchema, req.query);
    const h = await find(req.ctx.db, req.params.id);
    const rows = await req.ctx.db.webhookDelivery.findMany({
      where: {
        webhookId: h.id,
        ...(q.status ? { status: q.status } : {}),
        ...(q.event ? { event: q.event } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        event: true,
        eventId: true,
        status: true,
        attempts: true,
        responseCode: true,
        error: true,
        durationMs: true,
        replayOfId: true,
        nextRetryAt: true,
        lastAttemptAt: true,
        createdAt: true,
      },
    });
    const page = rows.slice(0, q.limit);
    return { deliveries: page, nextCursor: rows.length > q.limit ? page.at(-1)!.id : null };
  });

  app.get<{ Params: { id: string } }>('/webhook-deliveries/:id', manage, async (req) => {
    const d = await req.ctx.db.webhookDelivery.findFirst({ where: { id: req.params.id } });
    if (!d) throw notFound('Delivery');
    return d;
  });

  app.post<{ Params: { id: string } }>(
    '/webhook-deliveries/:id/replay',
    manage,
    async (req, reply) => {
      const d = await req.ctx.db.webhookDelivery.findFirst({ where: { id: req.params.id } });
      if (!d) throw notFound('Delivery');
      const r = await replay(d);
      await audit(auditActor(req), 'webhook.replay', { type: 'webhook_delivery', id: d.id });
      return reply.code(202).send({ deliveryId: r.id });
    },
  );
};

export default webhookRoutes;
