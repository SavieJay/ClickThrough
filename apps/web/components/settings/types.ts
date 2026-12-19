import type { PlanDef } from '@clickthrough/shared';

export interface BillingSummary {
  provider: 'stripe' | 'manual' | 'none';
  plan: PlanDef;
  subscription: {
    planId: string;
    status: 'trialing' | 'active' | 'past_due' | 'canceled' | 'incomplete';
    trialEndsAt: string | null;
    trialDaysLeft: number | null;
    trialExpired: boolean;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    hasBillingAccount: boolean;
  } | null;
  usage: { videos: number; seats: number; viewerSessions: number; aiRequests: number };
  plans: (PlanDef & { selfServe: boolean })[];
}
