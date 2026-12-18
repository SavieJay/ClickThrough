'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { BarChart, fmtNum, fmtPct } from '@/components/reports/charts';
import { KpiRow, dayLabel, type Totals } from '@/components/reports/kpis';
import { CsvButton, RangeSelect, ReportsTabs, rangeQuery } from '@/components/reports/common';

interface Overview {
  totals: Totals;
  series: { date: string; views: number; completions: number }[];
  topVideos: {
    id: string;
    title: string;
    views: number;
    completionRate: number | null;
    avgScore: number | null;
  }[];
}

export default function ReportsPage() {
  const { workspace } = useSession();
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Overview | null>(null);
  useEffect(() => {
    void api<Overview>(`/v1/reports/overview?${rangeQuery(days)}`).then(setData);
  }, [days, workspace.id]);

  return (
    <div className="max-w-6xl">
      <h1 className="mb-4 text-2xl font-semibold">Reports</h1>
      <ReportsTabs />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <RangeSelect value={days} onChange={setDays} />
        <span className="ml-auto flex gap-2">
          <CsvButton query={`kind=sessions&${rangeQuery(days)}`} label="Sessions CSV" />
          <CsvButton query="kind=viewers" label="Viewers CSV" />
        </span>
      </div>
      {!data ? (
        <p role="status">Loading…</p>
      ) : (
        <div className="space-y-8">
          <KpiRow t={data.totals} />
          <section className="rounded-lg border border-border p-4">
            <BarChart
              title="Views per day"
              valueName="views"
              data={data.series.map((d) => ({
                key: d.date,
                label: dayLabel(d.date),
                value: d.views,
                detail: `${d.completions} completed`,
              }))}
            />
          </section>
          <section>
            <h2 className="mb-2 text-lg font-semibold">Top videos</h2>
            {data.topVideos.length === 0 ? (
              <p className="text-sm text-slate-600">No views in this period.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-slate-600">
                  <tr>
                    <th className="py-2 font-medium">Video</th>
                    <th className="py-2 text-right font-medium">Views</th>
                    <th className="py-2 text-right font-medium">Completion</th>
                    <th className="py-2 text-right font-medium">Avg. score</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topVideos.map((v) => (
                    <tr key={v.id} className="border-t border-border">
                      <td className="py-2">
                        <Link
                          href={`/app/videos/${v.id}/analytics`}
                          className="text-primary hover:underline"
                        >
                          {v.title}
                        </Link>
                      </td>
                      <td className="py-2 text-right tabular-nums">{fmtNum(v.views)}</td>
                      <td className="py-2 text-right tabular-nums">{fmtPct(v.completionRate)}</td>
                      <td className="py-2 text-right tabular-nums">{fmtPct(v.avgScore)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
