import { Kpi, fmtNum, fmtPct, fmtSeconds } from './charts';

export interface Totals {
  views: number;
  uniqueViewers: number;
  completions: number;
  completionRate: number | null;
  avgWatchSeconds: number | null;
  avgScore: number | null;
  passRate: number | null;
}
export const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

export function KpiRow({ t }: { t: Totals }) {
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Kpi label="Views" value={fmtNum(t.views)} />
      <Kpi label="Unique viewers" value={fmtNum(t.uniqueViewers)} />
      <Kpi
        label="Completion rate"
        value={fmtPct(t.completionRate)}
        hint={`${fmtNum(t.completions)} completed`}
      />
      <Kpi label="Avg. watch time" value={fmtSeconds(t.avgWatchSeconds)} />
      <Kpi label="Avg. score" value={fmtPct(t.avgScore)} />
      <Kpi label="Pass rate" value={fmtPct(t.passRate)} />
    </dl>
  );
}
