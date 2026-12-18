'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { CsvButton, ReportsTabs, fmtDate } from '@/components/reports/common';

interface ViewerRow {
  id: string;
  name: string | null;
  email: string | null;
  sessions: number;
  updatedAt: string;
}
type Page = { viewers: ViewerRow[]; nextCursor: string | null };

export default function ViewersPage() {
  const { workspace } = useSession();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ViewerRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const url = (after?: string) =>
    `/v1/reports/viewers?${q ? `q=${encodeURIComponent(q)}&` : ''}${after ? `cursor=${after}` : ''}`;

  useEffect(() => {
    const t = setTimeout(() => {
      void api<Page>(url()).then((r) => {
        setRows(r.viewers);
        setCursor(r.nextCursor);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [q, workspace.id]);

  return (
    <div className="max-w-5xl">
      <h1 className="mb-4 text-2xl font-semibold">Reports</h1>
      <ReportsTabs />
      <p className="mb-4 max-w-2xl text-sm text-slate-600">
        Viewers appear here once they identify themselves (a form, an email gate or a personalised
        link). Anonymous views are counted in the dashboards and listed under Sessions.
      </p>
      <div className="mb-4 flex items-center gap-3">
        <Input
          aria-label="Search viewers by name or email"
          placeholder="Search viewers…"
          className="w-64"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="ml-auto">
          <CsvButton query="kind=viewers" />
        </span>
      </div>
      {!rows ? (
        <p role="status">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-600">No identified viewers yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-left text-slate-600">
            <tr>
              <th className="py-2 font-medium">Viewer</th>
              <th className="py-2 text-right font-medium">Sessions</th>
              <th className="py-2 text-right font-medium">Last active</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id} className="border-t border-border">
                <td className="py-2">
                  <Link
                    href={`/app/reports/viewers/${v.id}`}
                    className="text-primary hover:underline"
                  >
                    {v.name ?? v.email ?? v.id}
                  </Link>
                  {v.name && v.email && <div className="text-xs text-slate-600">{v.email}</div>}
                </td>
                <td className="py-2 text-right tabular-nums">{v.sessions}</td>
                <td className="py-2 text-right">{fmtDate(v.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {cursor && (
        <Button
          variant="outline"
          className="mt-4"
          onClick={async () => {
            const r = await api<Page>(url(cursor));
            setRows((x) => [...(x ?? []), ...r.viewers]);
            setCursor(r.nextCursor);
          }}
        >
          Load more
        </Button>
      )}
    </div>
  );
}
