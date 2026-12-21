import { PLANS, type Feature, type PlanDef } from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { env } from '../lib/env';

/**
 * The plan a workspace is entitled to right now. An expired trial or a canceled
 * subscription falls back to Starter. With BILLING_ENABLED off, everyone gets Enterprise.
 */
export async function effectivePlan(workspaceId: string): Promise<PlanDef> {
  // With billing switched off, every workspace has full access (all features, no limits).
  if (!env().BILLING_ENABLED) return PLANS.find((p) => p.id === 'enterprise')!;
  const sub = await prisma().subscription.findUnique({ where: { workspaceId } });
  const starter = PLANS[0]!;
  if (!sub) return starter;
  const now = Date.now();
  const active =
    (sub.status === 'trialing' && (!sub.trialEndsAt || sub.trialEndsAt.getTime() > now)) ||
    sub.status === 'active' ||
    sub.status === 'past_due';
  return (active && PLANS.find((p) => p.id === sub.planId)) || starter;
}

export async function hasFeature(workspaceId: string, feature: Feature): Promise<boolean> {
  return (await effectivePlan(workspaceId)).features.includes(feature);
}
