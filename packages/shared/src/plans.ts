export const FEATURES = [
  'scheduled_exports',
  'lms_export',
  'genie_ai',
  'white_label',
  'branching',
  'integrations',
  'sso',
  'custom_domain',
  'ip_allowlist',
  'audit_log',
] as const;
export type Feature = (typeof FEATURES)[number];

export interface PlanLimits {
  videos: number | null; // null = unlimited
  viewersPerMonth: number | null;
  seats: number | null;
  /** Genie requests per calendar month (0 when the plan has no Genie). */
  aiRequestsPerMonth: number | null;
}

export interface PlanDef {
  id: 'starter' | 'core' | 'pro' | 'enterprise';
  name: string;
  priceMonthly: number; // cents
  limits: PlanLimits;
  features: Feature[];
}

export const PLANS: PlanDef[] = [
  {
    id: 'starter',
    name: 'Starter',
    priceMonthly: 2900,
    limits: { videos: 10, viewersPerMonth: 500, seats: 1, aiRequestsPerMonth: 0 },
    features: [],
  },
  {
    id: 'core',
    name: 'Core',
    priceMonthly: 7900,
    limits: { videos: 50, viewersPerMonth: 5000, seats: 3, aiRequestsPerMonth: 0 },
    features: ['branching', 'integrations', 'scheduled_exports'],
  },
  {
    id: 'pro',
    name: 'Pro',
    priceMonthly: 19900,
    limits: { videos: 250, viewersPerMonth: 25000, seats: 10, aiRequestsPerMonth: 2000 },
    features: [
      'branching',
      'integrations',
      'scheduled_exports',
      'lms_export',
      'genie_ai',
      'white_label',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    priceMonthly: 0, // custom pricing
    limits: { videos: null, viewersPerMonth: null, seats: null, aiRequestsPerMonth: null },
    features: [...FEATURES],
  },
];

/** New workspaces trial the Pro plan for this many days with no card. */
export const TRIAL_PLAN_ID = 'pro' as const;
export const TRIAL_DAYS = 14;

export function planById(id: string): PlanDef | undefined {
  return PLANS.find((p) => p.id === id);
}
