'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  CsvButton,
  RangeSelect,
  ReportsTabs,
  SessionsTable,
  rangeQuery,
  type SessionRow,
} from '@/components/reports/common';

export default function SessionsPage() {
  const { workspace } = useSession();
  const [days, setDays] = useState(30);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);

  const query = useCallback(
    (after?: string) =>
      `${rangeQuery(days)}${q ? `&q=${encodeURIComponent(q)}` : ''}${status ? `&completed=${status}` : ''}${after ? `&cursor=${after}` : ''}`,
    [days, q, status],
  );
  useEffect(() => {
    const t = setTimeout(() => {
      void api<{ sessions: SessionRow[]; nextCursor: string | null }>(
        `/v1/reports/sessions?${query()}`,
      ).then((r) => {
        setRows(r.sessions);
        setCursor(r.nextCursor);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [query, workspace.id]);

  return (
    <div className="max-w-6xl">
      <h1 className="mb-4 text-2xl font-semibold">Reports</h1>
      <ReportsTabs />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <RangeSelect value={days} onChange={setDays} />
        <Input
          aria-label="Search by viewer name or email"
          placeholder="Search viewer…"
          className="w-56"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-600">Status</span>
          <select
            className="h-9 rounded-lg border border-border bg-background px-2"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All</option>
            <option value="true">Completed</option>
            <option value="false">In progress</option>
          </select>
        </label>
        <span className="ml-auto">
          <CsvButton query={`kind=sessions&${rangeQuery(days)}`} />
        </span>
      </div>
      {!rows ? <p role="status">Loading…</p> : <SessionsTable sessions={rows} />}
      {cursor && (
        <Button
          variant="outline"
          className="mt-4"
          onClick={async () => {
            const r = await api<{ sessions: SessionRow[]; nextCursor: string | null }>(
              `/v1/reports/sessions?${query(cursor)}`,
            );
            setRows((x) => [...(x ?? []), ...r.sessions]);
            setCursor(r.nextCursor);
          }}
        >
          Load more
        </Button>
      )}
    </div>
  );
}
