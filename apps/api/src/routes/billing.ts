import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parse } from '../lib/validate';
import { auditActor, requireWorkspace } from '../plugins/auth';
import { audit } from '../services/audit';
import type { Mailer } from '../services/mailer';
import {
  billingSummary,
  handleStripeEvent,
  openPortal,
  startCheckout,
  verifyStripeEvent,
} from '../services/billing';
import { prisma } from '../lib/db';

const checkoutSchema = z.object({ planId: z.enum(['starter', 'core', 'pro']) });

const billingRoutes =
  (mailer: Mailer): FastifyPluginAsync =>
  async (app) => {
    // Everyone in the workspace can see the plan and usage; only owners change it.
    app.get('/billing', { preHandler: requireWorkspace('workspace:read') }, async (req) =>
      billingSummary(req.ctx.workspaceId),
    );

    app.post(
      '/billing/checkout',
      { preHandler: requireWorkspace('billing:manage') },
      async (req) => {
        const { planId } = parse(checkoutSchema, req.body);
        const user = await prisma().user.findUniqueOrThrow({ where: { id: req.ctx.actorId! } });
        const r = await startCheckout(req.ctx.workspaceId, planId, user.email);
        await audit(auditActor(req), r.applied ? 'billing.plan_change' : 'billing.checkout', null, {
          planId,
        });
        return r;
      },
    );

    app.post('/billing/portal', { preHandler: requireWorkspace('billing:manage') }, async (req) =>
      openPortal(req.ctx.workspaceId),
    );

    // Stripe webhooks need the exact raw body for the signature.
    await app.register(async (hooks) => {
      hooks.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) =>
        done(null, body),
      );
      hooks.post(
        '/billing/stripe/webhook',
        { config: { csrf: false, rateLimit: { max: 600, timeWindow: '1 minute' } } },
        async (req) => {
          const evt = verifyStripeEvent(
            req.body as Buffer,
            req.headers['stripe-signature'] as string | undefined,
          );
          const handled = await handleStripeEvent(evt, mailer);
          return { received: true, duplicate: !handled };
        },
      );
    });
  };

export default billingRoutes;
