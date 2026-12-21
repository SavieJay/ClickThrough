'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Check, X } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { Kpi, fmtPct, fmtSeconds } from '@/components/reports/charts';
import { fmtDate, type SessionRow } from '@/components/reports/common';

interface SessionDetail {
  session: SessionRow & {
    utm: Record<string, string> | null;
    referrer: string | null;
    device: Record<string, string> | null;
  };
  viewerAttributes: Record<string, unknown> | null;
  path: string[];
  responses: {
    id: string;
    label: string;
    answer: string;
    isCorrect: boolean | null;
    attemptNo: number;
    timecode: number | null;
    at: string;
  }[];
  events: { id: string; type: string; at: string; t: number | null; detail: string | null }[];
  eventsTruncated: boolean;
}

const EVENT_NAMES: Record<string, string> = {
  'view.started': 'Started watching',
  heartbeat: 'Watching',
  play: 'Play',
  pause: 'Pause',
  seek: 'Seek',
  complete: 'Completed',
  'interaction.shown': 'Saw',
  click: 'Clicked',
  answer: 'Answered',
  branch: 'Branched',
  locale: 'Switched language',
  ended: 'Reached the end',
  rate: 'Changed speed',
  captions: 'Captions',
  chapter: 'Jumped to chapter',
  fullscreen: 'Full screen',
};
const tc = (t: number | null) =>
  t === null ? '' : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export default function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [d, setD] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<SessionDetail>(`/v1/reports/sessions/${id}`)
      .then(setD)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this session'));
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (!d) return <p role="status">Loading…</p>;
  const s = d.session;
  const events = d.events.filter((e) => e.type !== 'heartbeat');
  return (
    <div className="max-w-5xl">
      <Link
        href="/app/reports/sessions"
        className="mb-4 inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> Sessions
      </Link>
      <h1 className="text-2xl font-semibold">
        {s.viewer ? (s.viewer.name ?? s.viewer.email) : 'Anonymous viewer'} · {s.video.title}
      </h1>
      <p className="mt-1 text-sm text-slate-600">
        {fmtDate(s.startedAt)}
        {s.viewer && (
          <>
            {' · '}
            <Link
              href={`/app/reports/viewers/${s.viewer.id}`}
              className="text-primary hover:underline"
            >
              Viewer report
            </Link>
          </>
        )}
      </p>
      <dl className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Watched" value={fmtSeconds(s.watchedSeconds)} />
        <Kpi label="Furthest point" value={`${s.progressPct}%`} />
        <Kpi
          label="Score"
          value={fmtPct(s.scorePct)}
          hint={s.passed === null ? undefined : s.passed ? 'Passed' : 'Not passed'}
        />
        <Kpi label="Status" value={s.completed ? 'Completed' : 'In progress'} />
      </dl>

      <section className="mt-8">
        <h2 className="mb-2 text-lg font-semibold">Answers</h2>
        {d.responses.length === 0 ? (
          <p className="text-sm text-slate-600">No answers in this session.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-slate-600">
              <tr>
                <th className="py-2 pr-4 font-medium">Element</th>
                <th className="py-2 pr-4 font-medium">Answer</th>
                <th className="py-2 pr-4 font-medium">Result</th>
                <th className="py-2 font-medium">Attempt</th>
              </tr>
            </thead>
            <tbody>
              {d.responses.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="py-2 pr-4">{r.label}</td>
                  <td className="py-2 pr-4 whitespace-pre-wrap">{r.answer || '—'}</td>
                  <td className="py-2 pr-4">
                    {r.isCorrect === null ? (
                      '—'
                    ) : r.isCorrect ? (
                      <span className="inline-flex items-center gap-1 text-emerald-800">
                        <Check className="h-4 w-4" aria-hidden /> Correct
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-red-700">
                        <X className="h-4 w-4" aria-hidden /> Incorrect
                      </span>
                    )}
                  </td>
                  <td className="py-2 tabular-nums">{r.attemptNo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {d.path.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2 text-lg font-semibold">Path</h2>
          <ol className="flex flex-wrap items-center gap-2 text-sm">
            {d.path.map((p, i) => (
              <li key={i} className="rounded-full border border-border px-3 py-1">
                {i + 1}. {p}
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="mt-8 grid gap-8 md:grid-cols-2">
        <div>
          <h2 className="mb-2 text-lg font-semibold">Context</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-600">Device</dt>
            <dd>
              {[s.device?.type, s.device?.browser, s.device?.os].filter(Boolean).join(' · ') || '—'}
            </dd>
            <dt className="text-slate-600">Language</dt>
            <dd>{s.locale ?? '—'}</dd>
            <dt className="text-slate-600">Referrer</dt>
            <dd className="break-all">{s.referrer ?? '—'}</dd>
            {Object.entries(s.utm ?? {}).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-slate-600">{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
            {Object.entries(d.viewerAttributes ?? {}).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-slate-600">{k}</dt>
                <dd>{String(v)}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div>
          <h2 className="mb-2 text-lg font-semibold">Timeline</h2>
          <ol className="max-h-96 space-y-1 overflow-auto text-sm" aria-label="Session timeline">
            {events.map((e) => (
              <li key={e.id} className="flex gap-3">
                <span className="w-12 shrink-0 text-right tabular-nums text-slate-600">
                  {tc(e.t)}
                </span>
                <span>
                  {EVENT_NAMES[e.type] ?? e.type}
                  {e.detail && <span className="text-slate-700"> · {e.detail}</span>}
                </span>
              </li>
            ))}
          </ol>
          {d.eventsTruncated && (
            <p className="mt-1 text-xs text-slate-600">Showing the first 2,000 events.</p>
          )}
        </div>
      </section>
    </div>
  );
}
