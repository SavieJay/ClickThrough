'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/app/integrations', label: 'Integrations' },
  { href: '/app/integrations/webhooks', label: 'Webhooks' },
  { href: '/app/integrations/api-keys', label: 'API keys' },
];

export function IntegrationsHeader() {
  const pathname = usePathname();
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Integrations</h1>
      <nav aria-label="Integrations" className="mb-6 flex gap-1 border-b border-border">
        {TABS.map((t) => {
          const active =
            t.href === '/app/integrations' ? pathname === t.href : pathname.startsWith(t.href);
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

/** A secret shown exactly once, with a copy button. */
export function OneTimeSecret({
  label,
  value,
  onDone,
}: {
  label: string;
  value: string;
  onDone: () => void;
}) {
  return (
    <div
      role="status"
      className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
    >
      <p className="font-medium">{label}</p>
      <p className="mt-1">Copy it now. It will not be shown again.</p>
      <div className="mt-2 flex gap-2">
        <input
          readOnly
          aria-label={label}
          value={value}
          className="h-9 flex-1 rounded-lg border border-amber-300 bg-white px-2 font-mono text-xs"
          onFocus={(e) => e.currentTarget.select()}
        />
        <button
          type="button"
          className="rounded-lg border border-amber-400 bg-white px-3 text-sm hover:bg-amber-100"
          onClick={() => void navigator.clipboard?.writeText(value)}
        >
          Copy
        </button>
        <button type="button" className="rounded-lg px-3 text-sm underline" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

export interface WebhookRow {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  source: 'api' | 'zapier';
  active: boolean;
  disabledReason: string | null;
  last7Days?: Partial<Record<'success' | 'failed' | 'dead' | 'pending', number>>;
}
