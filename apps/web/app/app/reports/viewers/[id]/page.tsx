'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Download, EyeOff, Trash2 } from 'lucide-react';
import { can } from '@clickthrough/shared';
import { api, apiDownload, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Kpi, fmtNum, fmtPct, fmtSeconds } from '@/components/reports/charts';
import { SessionsTable, fmtDate, type SessionRow } from '@/components/reports/common';

interface ViewerDetail {
  viewer: {
    id: string;
    name: string | null;
    email: string | null;
    externalId: string | null;
    attributes: Record<string, unknown>;
    anonymized: boolean;
    createdAt: string;
  };
  stats: { sessions: number; completed: number; avgScore: number | null; watchedSeconds: number };
  sessions: SessionRow[];
}

export default function ViewerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { workspace } = useSession();
  const router = useRouter();
  const [d, setD] = useState<ViewerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'anonymize' | 'erase' | null>(null);
  const [busy, setBusy] = useState(false);
  const privacy = can(workspace.role, 'viewer:privacy');

  const load = useCallback(
    () =>
      api<ViewerDetail>(`/v1/reports/viewers/${id}`)
        .then(setD)
        .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this viewer')),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function act() {
    setBusy(true);
    try {
      if (confirm === 'erase') {
        await api(`/v1/viewers/${id}`, { method: 'DELETE' });
        router.push('/app/reports/viewers');
        return;
      }
      await api(`/v1/viewers/${id}/anonymize`, { method: 'POST' });
      setConfirm(null);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That did not work');
    } finally {
      setBusy(false);
    }
  }

  if (error && !d) return <p role="alert">{error}</p>;
  if (!d) return <p role="status">Loading…</p>;
  const v = d.viewer;
  return (
    <div className="max-w-5xl">
      <Link
        href="/app/reports/viewers"
        className="mb-4 inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> Viewers
      </Link>
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-2xl font-semibold">
            {v.anonymized ? 'Anonymised viewer' : (v.name ?? v.email ?? 'Viewer')}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {v.email && v.name ? `${v.email} · ` : ''}First seen {fmtDate(v.createdAt)}
          </p>
        </div>
        {privacy && (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void apiDownload(`/v1/viewers/${id}/export`, `viewer-${id}.json`)}
            >
              <Download className="h-4 w-4" aria-hidden /> Export data
            </Button>
            {!v.anonymized && (
              <Button variant="outline" size="sm" onClick={() => setConfirm('anonymize')}>
                <EyeOff className="h-4 w-4" aria-hidden /> Anonymise
              </Button>
            )}
            <Button variant="destructive" size="sm" onClick={() => setConfirm('erase')}>
              <Trash2 className="h-4 w-4" aria-hidden /> Delete data
            </Button>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <dl className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Sessions" value={fmtNum(d.stats.sessions)} />
        <Kpi label="Completed" value={fmtNum(d.stats.completed)} />
        <Kpi label="Avg. score" value={fmtPct(d.stats.avgScore)} />
        <Kpi label="Total watch time" value={fmtSeconds(d.stats.watchedSeconds)} />
      </dl>
      {Object.keys(v.attributes ?? {}).length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2 text-lg font-semibold">Attributes</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {Object.entries(v.attributes).map(([k, val]) => (
              <div key={k} className="contents">
                <dt className="text-slate-600">{k}</dt>
                <dd>{String(val)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <section className="mt-8">
        <h2 className="mb-2 text-lg font-semibold">Sessions</h2>
        <SessionsTable sessions={d.sessions} />
      </section>
      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm === 'erase' ? 'Delete this viewer’s data?' : 'Anonymise this viewer?'}
      >
        <p className="text-sm">
          {confirm === 'erase'
            ? 'This permanently deletes the viewer, all of their sessions, answers, events and recordings. Dashboards will no longer count these views. This cannot be undone.'
            : 'This removes their name, email, attributes and personal answers (forms, free text, recordings). Views and graded results stay in your dashboards without identifying them. This cannot be undone.'}
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setConfirm(null)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void act()}>
            {confirm === 'erase' ? 'Delete permanently' : 'Anonymise'}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
