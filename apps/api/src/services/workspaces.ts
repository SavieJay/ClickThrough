import type { Prisma } from '@prisma/client';
import { PLANS, TRIAL_DAYS, TRIAL_PLAN_ID } from '@clickthrough/shared';
import { prisma } from '../lib/db';
import { randomToken } from '../lib/crypto';

export async function ensurePlans(): Promise<void> {
  const db = prisma();
  for (const p of PLANS) {
    const data = {
      name: p.name,
      priceMonthly: p.priceMonthly,
      limits: p.limits as unknown as Prisma.InputJsonValue,
      features: p.features,
    };
    await db.plan.upsert({ where: { id: p.id }, create: { id: p.id, ...data }, update: data });
  }
}

export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'workspace'}-${randomToken(4)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')}`;
}

/** Create a workspace owned by `userId`, with a trial subscription. */
export async function createWorkspace(
  userId: string,
  name: string,
  tx: Prisma.TransactionClient = prisma(),
) {
  const plan = await tx.plan.findUnique({ where: { id: TRIAL_PLAN_ID } });
  if (!plan) await ensurePlans();
  return tx.workspace.create({
    data: {
      name,
      slug: slugify(name),
      memberships: { create: { userId, role: 'owner' } },
      subscription: {
        create: {
          planId: TRIAL_PLAN_ID,
          status: 'trialing',
          trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000),
        },
      },
    },
  });
}
