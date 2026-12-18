'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Download } from 'lucide-react';
import { apiDownload, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { fmtPct, fmtSeconds } from './charts';

export interface SessionRow {
  id: string;
  startedAt: string;
  video: { id: string; title: string };
  viewer: { id: string; name: string | null; email: string | null } | null;
  watchedSeconds: number;
  progressPct: number;
  completed: boolean;
  scorePct: number | null;
  passed: boolean | null;
  locale: string | null;
}

const TABS = [
  { href: '/app/reports', label: 'Overview' },
  { href: '/app/reports/sessions', label: 'Sessions' },
  { href: '/app/reports/viewers', label: 'Viewers' },
  { href: '/app/reports/exports', label: 'Scheduled exports' },
];

export function ReportsTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Reports" className="mb-6 flex gap-1 border-b border-border">
      {TABS.map((t) => {
        const active =
          t.href === '/app/reports' ? pathname === t.href : pathname.startsWith(t.href);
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
  );
}

export const RANGES = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
  { days: 365, label: 'Last 12 months' },
];

export function rangeQuery(days: number) {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  return `from=${from.toISOString().slice(0, 10)}&to=${to.toISOString().slice(0, 10)}`;
}

export function RangeSelect({ value, onChange }: { value: number; onChange: (d: number) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-slate-600">Date range</span>
      <select
        className="h-9 rounded-lg border border-border bg-background px-2"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {RANGES.map((r) => (
          <option key={r.days} value={r.days}>
            {r.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CsvButton({ query, label = 'Download CSV' }: { query: string; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await apiDownload(`/v1/reports/csv?${query}`, 'export.csv');
          } catch (err) {
            setError(err instanceof ApiError ? err.message : 'Download failed');
          } finally {
            setBusy(false);
          }
        }}
      >
        <Download className="h-4 w-4" aria-hidden /> {label}
      </Button>
      {error && (
        <span role="alert" className="text-sm text-red-700">
          {error}
        </span>
      )}
    </span>
  );
}

export const fmtDate = (s: string) =>
  new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function SessionsTable({
  sessions,
  showVideo = true,
}: {
  sessions: SessionRow[];
  showVideo?: boolean;
}) {
  if (!sessions.length) return <p className="text-sm text-slate-600">No sessions yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-slate-600">
          <tr>
            <th className="py-2 pr-4 font-medium">Started</th>
            <th className="py-2 pr-4 font-medium">Viewer</th>
            {showVideo && <th className="py-2 pr-4 font-medium">Video</th>}
            <th className="py-2 pr-4 text-right font-medium">Watched</th>
            <th className="py-2 pr-4 text-right font-medium">Progress</th>
            <th className="py-2 pr-4 text-right font-medium">Score</th>
            <th className="py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s) => (
            <tr key={s.id} className="border-t border-border">
              <td className="py-2 pr-4">
                <Link
                  href={`/app/reports/sessions/${s.id}`}
                  className="text-primary hover:underline"
                >
                  {fmtDate(s.startedAt)}
                </Link>
              </td>
              <td className="py-2 pr-4">
                {s.viewer ? (
                  <Link href={`/app/reports/viewers/${s.viewer.id}`} className="hover:underline">
                    {s.viewer.name ?? s.viewer.email}
                  </Link>
                ) : (
                  <span className="text-slate-600">Anonymous</span>
                )}
              </td>
              {showVideo && <td className="py-2 pr-4">{s.video.title}</td>}
              <td className="py-2 pr-4 text-right tabular-nums">{fmtSeconds(s.watchedSeconds)}</td>
              <td className="py-2 pr-4 text-right tabular-nums">{s.progressPct}%</td>
              <td className="py-2 pr-4 text-right tabular-nums">{fmtPct(s.scorePct)}</td>
              <td className="py-2">
                {s.completed ? 'Completed' : 'In progress'}
                {s.passed !== null && (s.passed ? ' · Passed' : ' · Not passed')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
