'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { can, WEBHOOK_EVENT_DESCRIPTIONS, WEBHOOK_EVENTS } from '@clickthrough/shared';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/auth/field';
import { IntegrationsHeader, OneTimeSecret, type WebhookRow } from '@/components/integrations/tabs';

export default function WebhooksPage() {
  const { workspace } = useSession();
  const allowed = can(workspace.role, 'webhook:manage');
  const [hooks, setHooks] = useState<WebhookRow[]>([]);
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [events, setEvents] = useState<string[]>(['session.completed', 'response.submitted']);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (allowed) setHooks((await api<{ webhooks: WebhookRow[] }>('/v1/webhooks')).webhooks);
  }, [allowed]);
  useEffect(() => {
    void load();
  }, [load, workspace.id]);

  return (
    <div className="max-w-4xl">
      <IntegrationsHeader />
      {!allowed ? (
        <p className="text-sm">Only admins can manage webhooks.</p>
      ) : (
        <>
          <p className="mb-4 max-w-2xl text-sm text-slate-600">
            Webhooks POST a signed JSON event to your server when something happens. Failed
            deliveries are retried for about two days; you can inspect and replay every delivery.
          </p>
          {secret && (
            <OneTimeSecret label="Signing secret" value={secret} onDone={() => setSecret(null)} />
          )}
          <FormError message={error} />
          <section className="mb-8">
            <h2 className="mb-2 text-lg font-semibold">Endpoints</h2>
            {hooks.length === 0 ? (
              <p className="text-sm text-slate-600">No webhooks yet.</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {hooks.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <Link
                        href={`/app/integrations/webhooks/${h.id}`}
                        className="break-all font-medium text-primary hover:underline"
                      >
                        {h.url}
                      </Link>
                      <div className="text-slate-600">
                        {h.source === 'zapier' ? 'Zapier · ' : ''}
                        {h.description ? `${h.description} · ` : ''}
                        {h.events.join(', ')}
                      </div>
                      {h.disabledReason && (
                        <div className="text-red-700">Disabled: {h.disabledReason}</div>
                      )}
                    </div>
                    <span className="text-xs tabular-nums text-slate-600">
                      7 days: {h.last7Days?.success ?? 0} delivered
                      {h.last7Days?.failed ? ` · ${h.last7Days.failed} retrying` : ''}
                      {h.last7Days?.dead ? ` · ${h.last7Days.dead} failed` : ''}
                    </span>
                    <span className={h.active ? 'text-emerald-800' : 'text-slate-600'}>
                      {h.active ? 'Active' : 'Off'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-lg font-semibold">Add an endpoint</h2>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                api<{ secret: string }>('/v1/webhooks', {
                  method: 'POST',
                  body: { url, description: description || null, events },
                })
                  .then(async (r) => {
                    setSecret(r.secret);
                    setUrl('');
                    setDescription('');
                    await load();
                  })
                  .catch((err) =>
                    setError(err instanceof ApiError ? err.message : 'Could not add the webhook'),
                  );
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="wh-url">Endpoint URL</Label>
                  <Input
                    id="wh-url"
                    type="url"
                    required
                    placeholder="https://"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="wh-desc">Description (optional)</Label>
                  <Input
                    id="wh-desc"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>
              </div>
              <fieldset>
                <legend className="text-sm font-medium">Events</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {WEBHOOK_EVENTS.map((ev) => (
                    <label key={ev} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={events.includes(ev)}
                        onChange={(e) =>
                          setEvents((x) =>
                            e.target.checked ? [...x, ev] : x.filter((y) => y !== ev),
                          )
                        }
                      />
                      <span>
                        <span className="font-mono text-xs">{ev}</span>
                        <span className="block text-xs text-slate-600">
                          {WEBHOOK_EVENT_DESCRIPTIONS[ev]}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <Button type="submit" disabled={!events.length}>
                Add endpoint
              </Button>
            </form>
          </section>

          <section className="mt-8 text-sm">
            <h2 className="mb-2 text-lg font-semibold">Verifying signatures</h2>
            <p className="max-w-2xl text-slate-600">
              Each request carries{' '}
              <code className="rounded bg-slate-100 px-1">x-clickthrough-signature: t=…,v1=…</code>.
              Compute HMAC-SHA256 of{' '}
              <code className="rounded bg-slate-100 px-1">{'`${t}.${rawBody}`'}</code> with your
              signing secret and compare it to <code className="rounded bg-slate-100 px-1">v1</code>
              ; reject requests older than five minutes. Deduplicate on the event{' '}
              <code className="rounded bg-slate-100 px-1">id</code>: retries and replays reuse it.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
