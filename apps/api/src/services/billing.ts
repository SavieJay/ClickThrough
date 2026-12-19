import Stripe from 'stripe';
import type { Subscription, SubscriptionStatus } from '@prisma/client';
import { PLANS, planById, type Feature, type PlanDef } from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { HttpError, badRequest } from '../lib/errors';
import { effectivePlan } from './entitlements';
import type { Mailer } from './mailer';

/**
 * Billing. With STRIPE_SECRET_KEY set, plan changes go through Stripe Checkout and the
 * Customer Portal, and Stripe webhooks are the source of truth. Without a key, outside
 * production, a clearly labelled "manual" adapter applies plan changes at once with no
 * payment, so the product can be developed and demoed. In production without a key,
 * billing endpoints answer 503.
 */
export type BillingProvider = 'stripe' | 'manual' | 'none';

export function billingProvider(): BillingProvider {
  const e = env();
  if (e.STRIPE_SECRET_KEY) return 'stripe';
  return e.NODE_ENV === 'production' ? 'none' : 'manual';
}

let client: Stripe | null = null;
export function stripe(): Stripe {
  const e = env();
  if (!e.STRIPE_SECRET_KEY)
    throw new HttpError(503, 'billing_unavailable', 'Billing is not configured.');
  if (!client) {
    const base = new URL(e.STRIPE_API_BASE);
    client = new Stripe(e.STRIPE_SECRET_KEY, {
      host: base.hostname,
      port: Number(base.port || (base.protocol === 'https:' ? 443 : 80)),
      protocol: base.protocol.replace(':', '') as 'http' | 'https',
      maxNetworkRetries: 2,
      telemetry: false,
      appInfo: { name: 'ClickThrough' },
    });
  }
  return client;
}

/** Self-serve plans and their Stripe prices. Enterprise is sold by contract. */
export function priceFor(planId: string): string | undefined {
  const e = env();
  return (
    {
      starter: e.STRIPE_PRICE_STARTER,
      core: e.STRIPE_PRICE_CORE,
      pro: e.STRIPE_PRICE_PRO,
    } as Record<string, string | undefined>
  )[planId];
}
function planForPrice(priceId: string): string | undefined {
  return ['starter', 'core', 'pro'].find((p) => priceFor(p) === priceId);
}

// ── Usage and limits ────────────────────────────────────────────────────────────────────

export function monthStart(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}
export const periodOf = (d: Date) => d.toISOString().slice(0, 7);

export async function usage(workspaceId: string) {
  const db = prisma();
  const since = monthStart();
  const [videos, members, invites, viewerSessions, aiRequests] = await Promise.all([
    db.video.count({ where: { workspaceId, deletedAt: null } }),
    db.membership.count({ where: { workspaceId, active: true } }),
    db.invitation.count({
      where: { workspaceId, acceptedAt: null, expiresAt: { gt: new Date() } },
    }),
    db.viewSession.count({ where: { workspaceId, startedAt: { gte: since } } }),
    db.aiUsage.count({ where: { workspaceId, createdAt: { gte: since } } }),
  ]);
  return { videos, seats: members + invites, viewerSessions, aiRequests };
}

/** The cheapest plan that includes a feature, for upgrade messages. */
export function lowestPlanWith(feature: Feature): PlanDef {
  return PLANS.find((p) => p.features.includes(feature)) ?? PLANS.at(-1)!;
}

/** Display names; `true` marks plural nouns ("are available"). */
const FEATURE_NAMES: Record<Feature, [string, boolean]> = {
  scheduled_exports: ['Scheduled exports', true],
  lms_export: ['LMS export', false],
  genie_ai: ['Genie', false],
  white_label: ['White label', false],
  branching: ['Branching', false],
  integrations: ['Integrations and webhooks', true],
  sso: ['Single sign-on', false],
  custom_domain: ['Custom domains', true],
  ip_allowlist: ['IP allowlists', true],
  audit_log: ['The audit log', false],
};

export async function assertFeature(workspaceId: string, feature: Feature) {
  const plan = await effectivePlan(workspaceId);
  if (plan.features.includes(feature)) return;
  const need = lowestPlanWith(feature);
  const [name, plural] = FEATURE_NAMES[feature];
  const scope = need.id === 'enterprise' ? '' : ' and above';
  throw new HttpError(
    402,
    'plan_required',
    `${name} ${plural ? 'are' : 'is'} available on the ${need.name} plan${scope}.`,
    { feature, plan: need.id },
  );
}

/** Hard limits (videos, seats). Viewer sessions are a soft limit: playback never stops. */
export async function assertLimit(workspaceId: string, limit: 'videos' | 'seats', adding = 1) {
  const plan = await effectivePlan(workspaceId);
  const max = plan.limits[limit];
  if (max === null) return;
  const used = (await usage(workspaceId))[limit];
  if (used + adding > max)
    throw new HttpError(
      402,
      'limit_reached',
      limit === 'videos'
        ? `Your ${plan.name} plan includes ${max} videos. Upgrade or delete a video to add more.`
        : `Your ${plan.name} plan includes ${max} seat${max === 1 ? '' : 's'}. Upgrade to invite more people.`,
      { limit, max, used },
    );
}

// ── Summary ─────────────────────────────────────────────────────────────────────────────

export async function billingSummary(workspaceId: string) {
  const [sub, plan, used] = await Promise.all([
    prisma().subscription.findUnique({ where: { workspaceId } }),
    effectivePlan(workspaceId),
    usage(workspaceId),
  ]);
  const trialDaysLeft =
    sub?.status === 'trialing' && sub.trialEndsAt
      ? Math.max(0, Math.ceil((sub.trialEndsAt.getTime() - Date.now()) / 86_400_000))
      : null;
  return {
    provider: billingProvider(),
    plan,
    subscription: sub
      ? {
          planId: sub.planId,
          status: sub.status,
          trialEndsAt: sub.trialEndsAt,
          trialDaysLeft,
          trialExpired: sub.status === 'trialing' && trialDaysLeft === 0,
          currentPeriodEnd: sub.currentPeriodEnd,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
          hasBillingAccount: Boolean(sub.stripeCustomerId),
        }
      : null,
    usage: used,
    plans: PLANS.map((p) => ({ ...p, selfServe: p.id !== 'enterprise' })),
  };
}

// ── Checkout and portal ─────────────────────────────────────────────────────────────────

const returnUrl = (q = '') => `${env().WEB_ORIGIN}/app/settings/billing${q}`;

export async function startCheckout(workspaceId: string, planId: string, email: string) {
  const plan = planById(planId);
  if (!plan || plan.id === 'enterprise')
    throw badRequest('Choose Starter, Core or Pro. Contact us for Enterprise.');
  const sub = await prisma().subscription.findUniqueOrThrow({ where: { workspaceId } });
  const provider = billingProvider();
  if (provider === 'none')
    throw new HttpError(503, 'billing_unavailable', 'Billing is not configured.');

  if (provider === 'manual') {
    await prisma().subscription.update({
      where: { workspaceId },
      data: {
        planId: plan.id,
        status: 'active',
        trialEndsAt: null,
        cancelAtPeriodEnd: false,
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      },
    });
    return { url: returnUrl('?checkout=success'), applied: true };
  }

  const price = priceFor(plan.id);
  if (!price)
    throw new HttpError(
      503,
      'billing_unavailable',
      `No Stripe price is configured for ${plan.name}.`,
    );
  const s = stripe();
  if (sub.stripeSubscriptionId && ['active', 'trialing', 'past_due'].includes(sub.status))
    throw badRequest(
      'This workspace already has a subscription. Use “Manage billing” to change plans.',
    );
  let customer = sub.stripeCustomerId;
  if (!customer) {
    const c = await s.customers.create(
      { email, metadata: { workspaceId } },
      { idempotencyKey: `customer-${workspaceId}` },
    );
    customer = c.id;
    await prisma().subscription.update({
      where: { workspaceId },
      data: { stripeCustomerId: customer },
    });
  }
  // Carry the rest of the free trial over (Stripe needs at least 48 hours of trial).
  const trialEnd =
    sub.status === 'trialing' &&
    sub.trialEndsAt &&
    sub.trialEndsAt.getTime() > Date.now() + 48 * 3600_000
      ? Math.floor(sub.trialEndsAt.getTime() / 1000)
      : undefined;
  const overage = env().STRIPE_PRICE_OVERAGE;
  const session = await s.checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: workspaceId,
    line_items: [{ price, quantity: 1 }, ...(overage ? [{ price: overage }] : [])],
    subscription_data: {
      metadata: { workspaceId, planId: plan.id },
      ...(trialEnd ? { trial_end: trialEnd } : {}),
    },
    allow_promotion_codes: true,
    success_url: returnUrl('?checkout=success'),
    cancel_url: returnUrl('?checkout=canceled'),
  });
  return { url: session.url!, applied: false };
}

export async function openPortal(workspaceId: string) {
  const sub = await prisma().subscription.findUniqueOrThrow({ where: { workspaceId } });
  if (billingProvider() !== 'stripe' || !sub.stripeCustomerId)
    throw badRequest('There is no billing account yet. Choose a plan first.');
  const session = await stripe().billingPortal.sessions.create({
    customer: sub.stripeCustomerId,
    return_url: returnUrl(),
  });
  return { url: session.url };
}

// ── Webhooks ────────────────────────────────────────────────────────────────────────────

export function verifyStripeEvent(
  raw: Buffer | string,
  signature: string | undefined,
): Stripe.Event {
  const secret = env().STRIPE_WEBHOOK_SECRET;
  if (!secret)
    throw new HttpError(503, 'billing_unavailable', 'Stripe webhooks are not configured.');
  if (!signature) throw badRequest('Missing Stripe-Signature');
  try {
    return stripe().webhooks.constructEvent(raw, signature, secret);
  } catch {
    throw badRequest('Invalid Stripe signature');
  }
}

const STATUS: Record<string, SubscriptionStatus> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  canceled: 'canceled',
  incomplete: 'incomplete',
  incomplete_expired: 'canceled',
  paused: 'canceled',
};

/** Copy a Stripe subscription onto our row. Always re-read from Stripe: events can arrive out of order. */
async function syncSubscription(stripeSubId: string, hintWorkspaceId?: string) {
  const s = await stripe().subscriptions.retrieve(stripeSubId);
  const customer = typeof s.customer === 'string' ? s.customer : s.customer.id;
  const row =
    (await prisma().subscription.findFirst({
      where: { OR: [{ stripeSubscriptionId: s.id }, { stripeCustomerId: customer }] },
    })) ??
    (hintWorkspaceId || s.metadata?.workspaceId
      ? await prisma().subscription.findUnique({
          where: { workspaceId: hintWorkspaceId ?? s.metadata.workspaceId! },
        })
      : null);
  if (!row) return null;
  const item = s.items.data.find((i) => planForPrice(i.price.id));
  const planId = (item && planForPrice(item.price.id)) ?? s.metadata?.planId ?? row.planId;
  const periodEnd =
    (item as { current_period_end?: number } | undefined)?.current_period_end ??
    (s as unknown as { current_period_end?: number }).current_period_end;
  return prisma().subscription.update({
    where: { id: row.id },
    data: {
      planId: planById(planId) ? planId : row.planId,
      status: STATUS[s.status] ?? 'incomplete',
      stripeCustomerId: customer,
      stripeSubscriptionId: s.id,
      trialEndsAt: s.trial_end ? new Date(s.trial_end * 1000) : null,
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : row.currentPeriodEnd,
      cancelAtPeriodEnd: Boolean(s.cancel_at_period_end),
    },
  });
}

/** Handle a verified event once. Returns false for duplicates. */
export async function handleStripeEvent(evt: Stripe.Event, mailer?: Mailer): Promise<boolean> {
  const claimed = await prisma().stripeEvent.createMany({
    data: [{ id: evt.id, type: evt.type }],
    skipDuplicates: true,
  });
  if (!claimed.count) return false;
  try {
    switch (evt.type) {
      case 'checkout.session.completed': {
        const cs = evt.data.object;
        if (cs.mode === 'subscription' && cs.subscription)
          await syncSubscription(
            typeof cs.subscription === 'string' ? cs.subscription : cs.subscription.id,
            cs.client_reference_id ?? undefined,
          );
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        await syncSubscription(evt.data.object.id);
        break;
      case 'invoice.payment_failed': {
        const inv = evt.data.object as Stripe.Invoice & { subscription?: string | { id: string } };
        const subId =
          (inv.parent?.subscription_details?.subscription as string | undefined) ??
          (typeof inv.subscription === 'string' ? inv.subscription : inv.subscription?.id);
        const row = subId ? await syncSubscription(subId) : null;
        if (row && mailer)
          await notifyOwners(
            row.workspaceId,
            mailer,
            'Your payment did not go through',
            `We could not charge the card on file for your ClickThrough subscription. Update it under Settings → Billing to keep your plan: ${returnUrl()}`,
          );
        break;
      }
      default:
        break;
    }
    return true;
  } catch (err) {
    // Let Stripe retry: release the claim.
    await prisma()
      .stripeEvent.delete({ where: { id: evt.id } })
      .catch(() => undefined);
    throw err;
  }
}

// ── Scheduled jobs ──────────────────────────────────────────────────────────────────────

async function notifyOwners(workspaceId: string, mailer: Mailer, subject: string, text: string) {
  const owners = await prisma().membership.findMany({
    where: { workspaceId, role: 'owner' },
    include: { user: true },
  });
  for (const o of owners) await mailer.send({ to: o.user.email, subject, text });
}

/** Email owners 3 days before a trial ends and once when it has ended. */
export async function sendTrialEmails(mailer: Mailer, now = new Date()) {
  const soon = new Date(now.getTime() + 3 * 86_400_000);
  const db = prisma();
  const ending = await db.subscription.findMany({
    where: {
      status: 'trialing',
      stripeSubscriptionId: null,
      trialReminderSentAt: null,
      trialEndsAt: { gt: now, lte: soon },
    },
  });
  for (const s of ending) {
    const days = Math.max(1, Math.ceil((s.trialEndsAt!.getTime() - now.getTime()) / 86_400_000));
    await notifyOwners(
      s.workspaceId,
      mailer,
      `Your ClickThrough trial ends in ${days} day${days === 1 ? '' : 's'}`,
      `Your free trial of the ${planById(s.planId)?.name ?? 'Pro'} plan ends on ${s.trialEndsAt!.toUTCString()}. Choose a plan to keep its features: ${returnUrl()}`,
    );
    await db.subscription.update({ where: { id: s.id }, data: { trialReminderSentAt: now } });
  }
  const ended = await db.subscription.findMany({
    where: {
      status: 'trialing',
      stripeSubscriptionId: null,
      trialEndedSentAt: null,
      trialEndsAt: { lte: now },
    },
  });
  for (const s of ended) {
    await notifyOwners(
      s.workspaceId,
      mailer,
      'Your ClickThrough trial has ended',
      `Your workspace now has the Starter plan's features and limits. Published videos keep playing. Choose a plan any time: ${returnUrl()}`,
    );
    await db.subscription.update({ where: { id: s.id }, data: { trialEndedSentAt: now } });
  }
  return { reminded: ending.length, ended: ended.length };
}

const METRIC = 'viewer_sessions';

/**
 * Report viewer sessions to the Stripe meter as deltas per workspace and month. The meter
 * event identifier makes a retry after a crash harmless.
 */
export async function reportUsage(now = new Date()) {
  if (billingProvider() !== 'stripe' || !env().STRIPE_PRICE_OVERAGE) return { reported: 0 };
  const subs = await prisma().subscription.findMany({
    where: { stripeCustomerId: { not: null }, status: { in: ['active', 'past_due', 'trialing'] } },
  });
  // Also settle the previous month during its first day, so late sessions are not lost.
  const periods = [monthStart(now)];
  if (now.getUTCDate() === 1) periods.unshift(monthStart(new Date(now.getTime() - 86_400_000)));
  let reported = 0;
  for (const sub of subs) {
    for (const start of periods) {
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
      const period = periodOf(start);
      const count = await prisma().viewSession.count({
        where: { workspaceId: sub.workspaceId, startedAt: { gte: start, lt: end } },
      });
      const row = await prisma().usageReport.upsert({
        where: {
          workspaceId_metric_period: { workspaceId: sub.workspaceId, metric: METRIC, period },
        },
        create: { workspaceId: sub.workspaceId, metric: METRIC, period },
        update: {},
      });
      const delta = count - row.reported; // erasures can lower the count; never report negatives
      if (delta <= 0) continue;
      await stripe().billing.meterEvents.create({
        event_name: env().STRIPE_METER_EVENT_NAME,
        identifier: `${sub.workspaceId}-${period}-${count}`,
        timestamp: Math.floor(Math.min(now.getTime(), end.getTime() - 1000) / 1000),
        payload: { stripe_customer_id: sub.stripeCustomerId!, value: String(delta) },
      });
      await prisma().usageReport.update({ where: { id: row.id }, data: { reported: count } });
      reported += delta;
    }
  }
  return { reported };
}

export type { Subscription };
