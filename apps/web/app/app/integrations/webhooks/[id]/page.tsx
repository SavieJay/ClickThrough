'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { FormError } from '@/components/auth/field';
import { fmtDate } from '@/components/reports/common';
import { IntegrationsHeader, OneTimeSecret, type WebhookRow } from '@/components/integrations/tabs';

interface Delivery {
  id: string;
  event: string;
  eventId: string;
  status: 'pending' | 'success' | 'failed' | 'dead';
  attempts: number;
  responseCode: number | null;
  error: string | null;
  durationMs: number | null;
  replayOfId: string | null;
  nextRetryAt: string | null;
  createdAt: string;
}
interface DeliveryDetail extends Delivery {
  payload: unknown;
  responseBody: string | null;
}

const STATUS: Record<Delivery['status'], { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'text-slate-700' },
  success: { label: 'Delivered', cls: 'text-emerald-800' },
  failed: { label: 'Retrying', cls: 'text-amber-800' },
  dead: { label: 'Failed', cls: 'text-red-700' },
};

export default function WebhookPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [hook, setHook] = useState<WebhookRow | null>(null);
  const [rows, setRows] = useState<Delivery[]>([]);
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<DeliveryDetail | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [h, d] = await Promise.all([
      api<WebhookRow>(`/v1/webhooks/${id}`),
      api<{ deliveries: Delivery[] }>(
        `/v1/webhooks/${id}/deliveries?limit=50${status ? `&status=${status}` : ''}`,
      ),
    ]);
    setHook(h);
    setRows(d.deliveries);
  }, [id, status]);
  useEffect(() => {
    load().catch((e) =>
      setError(e instanceof ApiError ? e.message : 'Could not load this webhook'),
    );
  }, [load]);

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

  if (!hook) return error ? <p role="alert">{error}</p> : <p role="status">Loading…</p>;
  return (
    <div className="max-w-5xl">
      <IntegrationsHeader />
      <Link
        href="/app/integrations/webhooks"
        className="mb-4 inline-flex items-center gap-1 text-sm text-slate-600 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> Webhooks
      </Link>
      <h2 className="break-all text-xl font-semibold">{hook.url}</h2>
      <p className="mt-1 text-sm text-slate-600">
        {hook.events.join(', ')} · {hook.active ? 'Active' : 'Off'}
        {hook.disabledReason && <span className="text-red-700"> · {hook.disabledReason}</span>}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            void run(() => api(`/v1/webhooks/${id}/test`, { method: 'POST' }), 'Test event queued.')
          }
        >
          Send test event
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            void run(() =>
              api(`/v1/webhooks/${id}`, { method: 'PATCH', body: { active: !hook.active } }),
            )
          }
        >
          {hook.active ? 'Turn off' : 'Turn on'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            void run(async () =>
              setSecret(
                (
                  await api<{ secret: string }>(`/v1/webhooks/${id}/rotate-secret`, {
                    method: 'POST',
                  })
                ).secret,
              ),
            )
          }
        >
          Rotate secret
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() =>
            void run(async () => {
              await api(`/v1/webhooks/${id}`, { method: 'DELETE' });
              router.push('/app/integrations/webhooks');
            })
          }
        >
          Delete
        </Button>
      </div>
      <div className="mt-4">
        {secret && (
          <OneTimeSecret label="New signing secret" value={secret} onDone={() => setSecret(null)} />
        )}
        <FormError message={error} />
        {notice && (
          <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
            {notice}
          </p>
        )}
      </div>

      <section className="mt-8">
        <div className="mb-2 flex items-center gap-3">
          <h3 className="text-lg font-semibold">Deliveries</h3>
          <label className="ml-auto flex items-center gap-2 text-sm">
            <span className="text-slate-600">Status</span>
            <select
              className="h-9 rounded-lg border border-border bg-background px-2"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">All</option>
              <option value="success">Delivered</option>
              <option value="failed">Retrying</option>
              <option value="dead">Failed</option>
              <option value="pending">Pending</option>
            </select>
          </label>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void run(load)}
            aria-label="Refresh deliveries"
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-slate-600">No deliveries yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-slate-600">
              <tr>
                <th className="py-2 font-medium">Time</th>
                <th className="py-2 font-medium">Event</th>
                <th className="py-2 font-medium">Status</th>
                <th className="py-2 text-right font-medium">Attempts</th>
                <th className="py-2 font-medium">Response</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t border-border">
                  <td className="py-2">
                    <button
                      type="button"
                      className="text-primary hover:underline"
                      onClick={() =>
                        void api<DeliveryDetail>(`/v1/webhook-deliveries/${d.id}`).then(setOpen)
                      }
                    >
                      {fmtDate(d.createdAt)}
                    </button>
                  </td>
                  <td className="py-2 font-mono text-xs">
                    {d.event}
                    {d.replayOfId && (
                      <span className="ml-1 font-sans text-slate-600">(replay)</span>
                    )}
                  </td>
                  <td className={`py-2 ${STATUS[d.status].cls}`}>
                    {STATUS[d.status].label}
                    {d.status === 'failed' && d.nextRetryAt && (
                      <span className="block text-xs text-slate-600">
                        next {fmtDate(d.nextRetryAt)}
                      </span>
                    )}
                  </td>
                  <td className="py-2 text-right tabular-nums">{d.attempts}</td>
                  <td className="py-2 text-xs">
                    {d.responseCode ?? d.error ?? '—'}
                    {d.durationMs !== null && (
                      <span className="text-slate-600"> · {d.durationMs} ms</span>
                    )}
                  </td>
                  <td className="py-2 text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        void run(
                          () => api(`/v1/webhook-deliveries/${d.id}/replay`, { method: 'POST' }),
                          'Replay queued.',
                        )
                      }
                    >
                      Replay<span className="sr-only"> delivery from {fmtDate(d.createdAt)}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {open && (
        <section className="mt-6 rounded-lg border border-border p-4" aria-label="Delivery details">
          <div className="flex items-center">
            <h3 className="font-semibold">
              {open.event} · {fmtDate(open.createdAt)}
            </h3>
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setOpen(null)}>
              Close
            </Button>
          </div>
          <p className="mt-1 text-xs text-slate-600">Event id {open.eventId}</p>
          <h4 className="mt-3 text-sm font-medium">Payload</h4>
          <pre className="mt-1 max-h-72 overflow-auto rounded bg-slate-50 p-2 text-xs">
            {JSON.stringify(open.payload, null, 2)}
          </pre>
          <h4 className="mt-3 text-sm font-medium">Response</h4>
          <pre className="mt-1 max-h-40 overflow-auto rounded bg-slate-50 p-2 text-xs">
            {open.responseCode ?? open.error ?? 'No response yet'}
            {open.responseBody ? `\n\n${open.responseBody}` : ''}
          </pre>
        </section>
      )}
    </div>
  );
}
