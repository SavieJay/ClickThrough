'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { can, FEATURES, type Feature } from '@clickthrough/shared';
import { useFlags } from '@/lib/flags';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { FormError } from '@/components/auth/field';
import { SettingsHeader } from '@/components/settings/settings-header';
import type { BillingSummary } from '@/components/settings/types';

const FEATURE_LABELS: Record<Feature, string> = {
  branching: 'Branching and multi-scene videos',
  integrations: 'Webhooks, Zapier and CRM sync',
  scheduled_exports: 'Scheduled report exports',
  lms_export: 'SCORM, xAPI and cmi5 export',
  genie_ai: 'Genie AI assistant',
  white_label: 'Remove ClickThrough branding',
  sso: 'SSO (SAML/OIDC) and SCIM',
  custom_domain: 'Custom player domain',
  ip_allowlist: 'IP allowlists',
  audit_log: 'Full audit log history',
};

const price = (cents: number) => (cents ? `$${cents / 100}` : 'Custom');
const fmt = (n: number | null) => (n === null ? 'Unlimited' : n.toLocaleString());

function Meter({ label, used, max }: { label: string; used: number; max: number | null }) {
  const pct = max ? Math.min(100, Math.round((used / max) * 100)) : 0;
  const over = max !== null && used >= max;
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className={over ? 'font-medium text-red-800' : 'text-slate-600'}>
          {used.toLocaleString()} of {fmt(max)}
        </span>
      </div>
      {max !== null && (
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={Math.min(used, max)}
          className="mt-1 h-2 overflow-hidden rounded-full bg-muted"
        >
          <div
            className={over ? 'h-full rounded-full bg-red-700' : 'h-full rounded-full bg-primary'}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
}

export default function BillingPage() {
  const flags = useFlags();
  if (!flags) return null;
  if (!flags.billing)
    return (
      <div className="max-w-3xl">
        <SettingsHeader />
        <p className="text-sm text-slate-600">
          Billing is turned off on this deployment. Every workspace has all features with no usage
          limits.
        </p>
      </div>
    );
  return <BillingDetails />;
}

function BillingDetails() {
  const { workspace, refresh } = useSession();
  const manage = can(workspace.role, 'billing:manage');
  const [data, setData] = useState<BillingSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<string | null>(null);
  useEffect(() => {
    setCheckout(new URLSearchParams(window.location.search).get('checkout'));
  }, []);

  const load = useCallback(async () => {
    setData(await api<BillingSummary>('/v1/billing'));
  }, []);
  useEffect(() => {
    void load().catch(() => setError('Could not load billing'));
  }, [load, workspace.id]);

  async function choose(planId: string) {
    setBusy(planId);
    setError(null);
    try {
      const r = await api<{ url: string; applied?: boolean }>('/v1/billing/checkout', {
        method: 'POST',
        body: { planId },
      });
      if (r.applied) {
        await load();
        await refresh();
      } else window.location.assign(r.url);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start checkout');
    } finally {
      setBusy(null);
    }
  }

  async function portal() {
    setBusy('portal');
    setError(null);
    try {
      const r = await api<{ url: string }>('/v1/billing/portal', { method: 'POST' });
      window.location.assign(r.url);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not open billing');
      setBusy(null);
    }
  }

  const sub = data?.subscription;

  return (
    <div className="max-w-5xl">
      <SettingsHeader />
      {checkout === 'success' && (
        <p role="status" className="mb-4 rounded-md bg-green-50 p-3 text-sm text-green-900">
          Thanks! Your plan is updated. It can take a few seconds to show here.
        </p>
      )}
      <FormError message={error} />
      {!data ? (
        <p className="text-sm text-slate-600">Loading…</p>
      ) : (
        <>
          <section aria-labelledby="current-plan" className="rounded-lg border border-border p-5">
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="current-plan" className="text-lg font-semibold">
                {data.plan.name} plan
              </h2>
              {sub?.status === 'trialing' && !sub.trialExpired && (
                <Badge tone="info">
                  Trial: {sub.trialDaysLeft} day{sub.trialDaysLeft === 1 ? '' : 's'} left
                </Badge>
              )}
              {sub?.trialExpired && <Badge tone="warning">Trial ended</Badge>}
              {sub?.status === 'past_due' && <Badge tone="danger">Payment failed</Badge>}
              {sub?.status === 'canceled' && <Badge tone="warning">Canceled</Badge>}
              {sub?.cancelAtPeriodEnd && sub.currentPeriodEnd && (
                <Badge tone="warning">
                  Ends {new Date(sub.currentPeriodEnd).toLocaleDateString()}
                </Badge>
              )}
              {manage && sub?.hasBillingAccount && (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={portal}
                  disabled={busy !== null}
                >
                  Manage billing
                </Button>
              )}
            </div>
            {sub?.status === 'past_due' && (
              <p className="mt-2 text-sm text-red-800">
                We could not charge your card. Update your payment method to keep this plan.
              </p>
            )}
            {sub?.trialExpired && (
              <p className="mt-2 text-sm text-slate-700">
                Your workspace now has Starter features and limits. Published videos keep playing.
              </p>
            )}
            {data.provider === 'manual' && (
              <p className="mt-2 text-sm text-slate-600">
                Development mode: no payment provider is configured, so plan changes apply at once.
              </p>
            )}
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Meter label="Videos" used={data.usage.videos} max={data.plan.limits.videos} />
              <Meter label="Seats" used={data.usage.seats} max={data.plan.limits.seats} />
              <Meter
                label="Viewer sessions this month"
                used={data.usage.viewerSessions}
                max={data.plan.limits.viewersPerMonth}
              />
              {data.plan.limits.aiRequestsPerMonth !== 0 && (
                <Meter
                  label="Genie requests this month"
                  used={data.usage.aiRequests}
                  max={data.plan.limits.aiRequestsPerMonth}
                />
              )}
            </div>
            {data.plan.limits.viewersPerMonth !== null && (
              <p className="mt-3 text-xs text-slate-600">
                Viewer sessions over the monthly allowance are billed as usage; playback never
                stops.
              </p>
            )}
          </section>

          <h2 className="mt-8 text-lg font-semibold">Plans</h2>
          <ul className="mt-3 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            {data.plans.map((p) => {
              const current = p.id === data.plan.id && sub?.status !== 'trialing';
              return (
                <li
                  key={p.id}
                  className={
                    'flex flex-col rounded-lg border p-4 ' +
                    (p.id === data.plan.id ? 'border-primary' : 'border-border')
                  }
                >
                  <h3 className="font-semibold">{p.name}</h3>
                  <p className="mt-1 text-2xl font-semibold">
                    {price(p.priceMonthly)}
                    {p.priceMonthly > 0 && (
                      <span className="text-sm font-normal text-slate-600"> / month</span>
                    )}
                  </p>
                  <ul className="mt-3 space-y-1 text-sm">
                    <li>{fmt(p.limits.videos)} videos</li>
                    <li>{fmt(p.limits.viewersPerMonth)} viewers / month</li>
                    <li>
                      {fmt(p.limits.seats)} seat{p.limits.seats === 1 ? '' : 's'}
                    </li>
                    {FEATURES.filter((f) => p.features.includes(f)).map((f) => (
                      <li key={f} className="flex gap-1.5">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-green-700" aria-hidden />
                        {FEATURE_LABELS[f]}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-auto pt-4">
                    {current ? (
                      <p className="text-sm font-medium">Current plan</p>
                    ) : !p.selfServe ? (
                      <a
                        className="text-sm font-medium underline"
                        href="mailto:sales@example.com?subject=ClickThrough%20Enterprise"
                      >
                        Contact sales
                      </a>
                    ) : manage ? (
                      <Button
                        className="w-full"
                        variant={p.id === data.plan.id ? 'default' : 'outline'}
                        disabled={
                          busy !== null || (sub?.hasBillingAccount && sub.status === 'active')
                        }
                        onClick={() => choose(p.id)}
                        aria-label={`Choose ${p.name}`}
                      >
                        {busy === p.id ? 'Opening…' : `Choose ${p.name}`}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          {manage && sub?.hasBillingAccount && sub.status === 'active' && (
            <p className="mt-3 text-sm text-slate-600">
              To switch plans or cancel, use Manage billing.
            </p>
          )}
          {!manage && (
            <p className="mt-3 text-sm text-slate-600">
              Only workspace owners can change the plan.
            </p>
          )}
        </>
      )}
    </div>
  );
}
