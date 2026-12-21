'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useFlags } from '@/lib/flags';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/app/settings', label: 'General' },
  { href: '/app/settings/billing', label: 'Plan & billing' },
  { href: '/app/settings/security', label: 'Security' },
];

export function SettingsHeader({ title = 'Workspace settings' }: { title?: string }) {
  const pathname = usePathname();
  const flags = useFlags();
  const tabs = TABS.filter((t) => t.href !== '/app/settings/billing' || flags?.billing);
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">{title}</h1>
      <nav aria-label="Settings" className="mb-6 flex gap-1 border-b border-border">
        {tabs.map((t) => {
          const active = pathname === t.href;
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                '-mb-px border-b-2 px-3 py-2 text-sm',
                active
                  ? 'border-primary font-medium'
                  : 'border-transparent text-slate-600 hover:text-foreground',
              )}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
    </>
  );
}

/** Shown in place of a feature the workspace's plan lacks. */
export function PlanNote({ plan, children }: { plan: string; children?: React.ReactNode }) {
  return (
    <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      {children ?? 'This feature'} is available on the {plan} plan.{' '}
      <Link href="/app/settings/billing" className="font-medium underline">
        See plans
      </Link>
    </p>
  );
}
