import type { FastifyPluginAsync } from 'fastify';
import { WEBHOOK_EVENTS, zapierSubscribeSchema, type WebhookEvent } from '@clickthrough/shared';
import { parse } from '../lib/validate';
import { badRequest, notFound } from '../lib/errors';
import { validateUrl } from '../lib/safe-fetch';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import { newSecret, sealSecret, type EventEnvelope } from '../services/webhooks';
import { SAMPLE_EVENTS } from '../services/event-samples';
import { assertFeature } from '../services/billing';

/**
 * Zapier REST hooks (https://platform.zapier.com/build/hook-trigger). The Zapier app
 * authenticates with a workspace API key, subscribes a hook URL per Zap, and unsubscribes when
 * the Zap is turned off. Deliveries use the normal webhook pipeline (signed, retried, logged);
 * a 410 from Zapier deletes the hook.
 */
export function flatten(evt: Pick<EventEnvelope, 'id' | 'type' | 'createdAt' | 'data'>) {
  return { id: evt.id, event: evt.type, createdAt: evt.createdAt, ...evt.data };
}

const zapierRoutes: FastifyPluginAsync = async (app) => {
  const manage = { preHandler: requireWorkspace('webhook:manage') };

  app.post('/zapier/hooks', manage, async (req, reply) => {
    const input = parse(zapierSubscribeSchema, req.body);
    await assertFeature(req.ctx.workspaceId, 'integrations');
    await validateUrl(input.hookUrl);
    const hook = await req.ctx.db.webhook.create({
      data: {
        workspaceId: req.ctx.workspaceId,
        url: input.hookUrl,
        description: `Zapier: ${input.event}`,
        events: [input.event],
        source: 'zapier',
        secretEnc: sealSecret(newSecret()),
        createdById: req.ctx.actorType === 'user' ? req.ctx.actorId : null,
      },
    });
    await audit(
      auditActor(req),
      'zapier.subscribe',
      { type: 'webhook', id: hook.id },
      { event: input.event },
    );
    return reply.code(201).send({ id: hook.id });
  });

  app.delete<{ Params: { id: string } }>('/zapier/hooks/:id', manage, async (req, reply) => {
    const { count } = await req.ctx.db.webhook.deleteMany({
      where: { id: req.params.id, source: 'zapier' },
    });
    if (!count) throw notFound('Hook');
    await audit(auditActor(req), 'zapier.unsubscribe', { type: 'webhook', id: req.params.id });
    return reply.code(204).send();
  });

  app.get<{ Params: { event: string } }>('/zapier/samples/:event', manage, async (req) => {
    const event = req.params.event as WebhookEvent;
    if (!WEBHOOK_EVENTS.includes(event)) throw badRequest('Unknown event');
    const recent = await req.ctx.db.webhookDelivery.findMany({
      where: { event, replayOfId: null },
      orderBy: { createdAt: 'desc' },
      distinct: ['eventId'],
      take: 3,
      select: { payload: true },
    });
    if (recent.length) return recent.map((r) => flatten(r.payload as unknown as EventEnvelope));
    return [
      flatten({
        id: 'evt_sample',
        type: event,
        createdAt: new Date().toISOString(),
        data: SAMPLE_EVENTS[event],
      }),
    ];
  });
};

export default zapierRoutes;
