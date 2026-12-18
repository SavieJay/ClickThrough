'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, Play, Trash2 } from 'lucide-react';
import { can } from '@clickthrough/shared';
import { api, apiDownload, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import type { Page, Video } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/auth/field';
import { ReportsTabs, fmtDate } from '@/components/reports/common';

interface Schedule {
  id: string;
  name: string;
  kind: 'responses' | 'sessions' | 'viewers';
  videoId: string | null;
  frequency: 'daily' | 'weekly';
  hourUtc: number;
  weekday: number | null;
  emails: string[];
  webhookUrl: string | null;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
}
interface Run {
  id: string;
  scheduleId: string | null;
  kind: string;
  status: 'running' | 'ready' | 'failed';
  rows: number;
  error: string | null;
  createdAt: string;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const KINDS = { responses: 'Responses', sessions: 'Sessions', viewers: 'Viewers' };
const blank = {
  name: '',
  kind: 'responses' as Schedule['kind'],
  videoId: '',
  frequency: 'weekly' as Schedule['frequency'],
  hourUtc: 6,
  weekday: 1,
  emails: '',
  webhookUrl: '',
};
const selectCls = 'h-9 w-full rounded-lg border border-border bg-background px-2 text-sm';

export default function ExportsPage() {
  const { workspace } = useSession();
  const editable = can(workspace.role, 'report:export');
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [videos, setVideos] = useState<Video[]>([]);
  const [form, setForm] = useState(blank);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!editable) return;
    const [s, r] = await Promise.all([
      api<{ schedules: Schedule[] }>('/v1/exports/schedules'),
      api<{ runs: Run[] }>('/v1/exports/runs'),
    ]);
    setSchedules(s.schedules);
    setRuns(r.runs);
  }, [editable]);
  useEffect(() => {
    void load();
    void api<Page<Video>>('/v1/videos?limit=100').then((p) => setVideos(p.data));
  }, [load, workspace.id]);

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice(ok);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  }

  if (!editable)
    return (
      <div className="max-w-5xl">
        <h1 className="mb-4 text-2xl font-semibold">Reports</h1>
        <ReportsTabs />
        <p className="text-sm">Ask an editor or admin to set up scheduled exports.</p>
      </div>
    );

  const set = <K extends keyof typeof blank>(k: K, v: (typeof blank)[K]) =>
    setForm((f) => ({ ...f, [k]: v }));
  return (
    <div className="max-w-5xl">
      <h1 className="mb-4 text-2xl font-semibold">Reports</h1>
      <ReportsTabs />
      <FormError message={error} />
      {notice && (
        <p
          role="status"
          className="mb-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
        >
          {notice}
        </p>
      )}

      <section className="mb-10">
        <h2 className="mb-2 text-lg font-semibold">Schedules</h2>
        {schedules.length === 0 ? (
          <p className="text-sm text-slate-600">No scheduled exports yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {schedules.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{s.name}</div>
                  <div className="text-slate-600">
                    {KINDS[s.kind]}
                    {s.videoId &&
                      ` · ${videos.find((v) => v.id === s.videoId)?.title ?? 'video'}`}{' '}
                    · {s.frequency === 'daily' ? 'Daily' : `Weekly on ${DAYS[s.weekday ?? 1]}`} at{' '}
                    {String(s.hourUtc).padStart(2, '0')}:00 UTC · Next {fmtDate(s.nextRunAt)}
                  </div>
                  <div className="text-slate-600">
                    {[...s.emails, s.webhookUrl ? `webhook ${new URL(s.webhookUrl).host}` : null]
                      .filter(Boolean)
                      .join(', ')}
                  </div>
                </div>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={(e) =>
                      void run(() =>
                        api(`/v1/exports/schedules/${s.id}`, {
                          method: 'PUT',
                          body: { ...s, enabled: e.target.checked },
                        }),
                      )
                    }
                  />
                  Enabled
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void run(
                      () => api(`/v1/exports/schedules/${s.id}/run`, { method: 'POST' }),
                      'Export queued. It will appear under recent exports.',
                    )
                  }
                >
                  <Play className="h-4 w-4" aria-hidden /> Run now
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Delete ${s.name}`}
                  onClick={() =>
                    void run(() => api(`/v1/exports/schedules/${s.id}`, { method: 'DELETE' }))
                  }
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mb-10 rounded-lg border border-border p-4">
        <h2 className="mb-3 text-lg font-semibold">New scheduled export</h2>
        <form
          className="grid gap-4 md:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api('/v1/exports/schedules', {
                method: 'POST',
                body: {
                  name: form.name,
                  kind: form.kind,
                  videoId: form.videoId || null,
                  frequency: form.frequency,
                  hourUtc: form.hourUtc,
                  weekday: form.frequency === 'weekly' ? form.weekday : null,
                  emails: form.emails.split(/[\s,;]+/).filter(Boolean),
                  webhookUrl: form.webhookUrl.trim() || null,
                },
              });
              setForm(blank);
            }, 'Scheduled export created.');
          }}
        >
          <div>
            <Label htmlFor="ex-name">Name</Label>
            <Input
              id="ex-name"
              required
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="ex-kind">Data</Label>
            <select
              id="ex-kind"
              className={selectCls}
              value={form.kind}
              onChange={(e) => set('kind', e.target.value as Schedule['kind'])}
            >
              <option value="responses">Responses (one column per question)</option>
              <option value="sessions">Sessions</option>
              <option value="viewers">Viewers</option>
            </select>
          </div>
          <div>
            <Label htmlFor="ex-video">Video</Label>
            <select
              id="ex-video"
              className={selectCls}
              value={form.videoId}
              disabled={form.kind === 'viewers'}
              onChange={(e) => set('videoId', e.target.value)}
            >
              <option value="">All videos</option>
              {videos.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <Label htmlFor="ex-freq">Every</Label>
              <select
                id="ex-freq"
                className={selectCls}
                value={form.frequency}
                onChange={(e) => set('frequency', e.target.value as Schedule['frequency'])}
              >
                <option value="daily">Day</option>
                <option value="weekly">Week</option>
              </select>
            </div>
            <div>
              <Label htmlFor="ex-day">On</Label>
              <select
                id="ex-day"
                className={selectCls}
                value={form.weekday}
                disabled={form.frequency === 'daily'}
                onChange={(e) => set('weekday', Number(e.target.value))}
              >
                {DAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="ex-hour">At (UTC)</Label>
              <select
                id="ex-hour"
                className={selectCls}
                value={form.hourUtc}
                onChange={(e) => set('hourUtc', Number(e.target.value))}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <Label htmlFor="ex-emails">Email to</Label>
            <Input
              id="ex-emails"
              placeholder="ops@example.com, lead@example.com"
              value={form.emails}
              onChange={(e) => set('emails', e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="ex-hook">Webhook URL (optional)</Label>
            <Input
              id="ex-hook"
              type="url"
              placeholder="https://"
              value={form.webhookUrl}
              onChange={(e) => set('webhookUrl', e.target.value)}
            />
          </div>
          <p className="text-xs text-slate-600 md:col-span-2">
            Each run covers the period since the previous run. Recipients get a download link that
            expires after 7 days. Webhooks receive a signed JSON notification.
          </p>
          <div className="md:col-span-2">
            <Button type="submit">Create schedule</Button>
          </div>
        </form>
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Recent exports</h2>
        {runs.length === 0 ? (
          <p className="text-sm text-slate-600">No exports have run yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-slate-600">
              <tr>
                <th className="py-2 font-medium">When</th>
                <th className="py-2 font-medium">Data</th>
                <th className="py-2 text-right font-medium">Rows</th>
                <th className="py-2 font-medium">Status</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="py-2">{fmtDate(r.createdAt)}</td>
                  <td className="py-2">{KINDS[r.kind as Schedule['kind']] ?? r.kind}</td>
                  <td className="py-2 text-right tabular-nums">{r.rows}</td>
                  <td className="py-2">
                    {r.status === 'failed'
                      ? `Failed: ${r.error ?? ''}`
                      : r.status === 'ready'
                        ? 'Ready'
                        : 'Running'}
                  </td>
                  <td className="py-2 text-right">
                    {r.status === 'ready' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          void run(() =>
                            apiDownload(`/v1/exports/runs/${r.id}/download`, `${r.kind}.csv`),
                          )
                        }
                      >
                        <Download className="h-4 w-4" aria-hidden /> Download
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
