'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { BarChart, RetentionChart, ShareBars, fmtNum, fmtPct } from '@/components/reports/charts';
import { KpiRow, dayLabel, type Totals } from '@/components/reports/kpis';
import {
  CsvButton,
  RangeSelect,
  SessionsTable,
  rangeQuery,
  type SessionRow,
} from '@/components/reports/common';

interface Option {
  id: string;
  label: string;
  correct: boolean;
  count: number;
  share: number | null;
}
interface InteractionStat {
  id: string;
  type: string;
  label: string;
  startTime: number;
  shown: number;
  clicks: number;
  responses: number;
  correctRate: number | null;
  options?: Option[];
  average?: number | null;
}
interface VideoReport {
  video: { id: string; title: string };
  totals: Totals;
  series: { date: string; views: number; completions: number }[];
  dropoff: { pct: number; viewers: number; share: number | null }[];
  interactions: InteractionStat[];
  paths: { scenes: string[]; count: number }[];
}

const tc = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export default function VideoAnalyticsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [days, setDays] = useState(30);
  const [r, setR] = useState<VideoReport | null>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const q = rangeQuery(days);
    Promise.all([
      api<VideoReport>(`/v1/reports/videos/${id}?${q}`),
      api<{ sessions: SessionRow[] }>(`/v1/reports/sessions?videoId=${id}&${q}&limit=25`),
    ])
      .then(([rep, s]) => {
        setR(rep);
        setSessions(s.sessions);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load analytics'));
  }, [id, days]);

  if (error) return <p role="alert">{error}</p>;
  if (!r) return <p role="status">Loading…</p>;
  return (
    <div className="max-w-6xl">
      <Link
        href={`/app/videos/${id}`}
        className="mb-4 inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> {r.video.title}
      </Link>
      <h1 className="mb-4 text-2xl font-semibold">Analytics: {r.video.title}</h1>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <RangeSelect value={days} onChange={setDays} />
        <span className="ml-auto flex gap-2">
          <CsvButton
            query={`kind=responses&videoId=${id}&${rangeQuery(days)}`}
            label="Responses CSV"
          />
          <CsvButton
            query={`kind=sessions&videoId=${id}&${rangeQuery(days)}`}
            label="Sessions CSV"
          />
        </span>
      </div>
      <div className="space-y-8">
        <KpiRow t={r.totals} />
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-lg border border-border p-4">
            <BarChart
              title="Views per day"
              valueName="views"
              data={r.series.map((d) => ({
                key: d.date,
                label: dayLabel(d.date),
                value: d.views,
                detail: `${d.completions} completed`,
              }))}
            />
          </section>
          <section className="rounded-lg border border-border p-4">
            <RetentionChart points={r.dropoff} />
          </section>
        </div>

        <section>
          <h2 className="mb-3 text-lg font-semibold">Interactions</h2>
          {r.interactions.length === 0 ? (
            <p className="text-sm text-slate-600">This video has no interactive elements.</p>
          ) : (
            <ul className="grid gap-4 md:grid-cols-2">
              {r.interactions.map((it) => (
                <li key={it.id} className="rounded-lg border border-border p-4">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="font-medium">{it.label}</h3>
                    <span className="text-xs tabular-nums text-slate-600">
                      at {tc(it.startTime)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-slate-700">
                    Seen by {fmtNum(it.shown)} · {fmtNum(it.responses)} answered
                    {it.clicks > 0 && ` · ${fmtNum(it.clicks)} clicked`}
                    {it.correctRate !== null && ` · ${fmtPct(it.correctRate)} correct`}
                    {it.average !== undefined && ` · average ${it.average ?? '—'}`}
                  </p>
                  {it.options && it.responses > 0 && (
                    <div className="mt-3">
                      <ShareBars label={`Answers to ${it.label}`} items={it.options} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {r.paths.length > 0 && (
          <section>
            <h2 className="mb-2 text-lg font-semibold">Most common paths</h2>
            <table className="w-full text-sm">
              <thead className="text-left text-slate-600">
                <tr>
                  <th className="py-2 font-medium">Path through scenes</th>
                  <th className="py-2 text-right font-medium">Views</th>
                </tr>
              </thead>
              <tbody>
                {r.paths.map((p, i) => (
                  <tr key={i} className="border-t border-border">
                    <td className="py-2">{p.scenes.join(' → ')}</td>
                    <td className="py-2 text-right tabular-nums">{p.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <section>
          <h2 className="mb-2 text-lg font-semibold">Recent sessions</h2>
          <SessionsTable sessions={sessions} showVideo={false} />
          <Link
            href="/app/reports/sessions"
            className="mt-2 inline-block text-sm text-primary hover:underline"
          >
            All sessions
          </Link>
        </section>
      </div>
    </div>
  );
}
