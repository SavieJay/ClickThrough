'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  can,
  HUBSPOT_SYNC_EVENTS,
  WEBHOOK_EVENT_DESCRIPTIONS,
  type HubspotConfig,
} from '@clickthrough/shared';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/auth/field';
import { fmtDate } from '@/components/reports/common';
import { IntegrationsHeader } from '@/components/integrations/tabs';

interface Connection {
  id: string;
  active: boolean;
  status: 'connected' | 'error';
  lastError: string | null;
  lastSyncAt: string | null;
  account: string | null;
  config: Partial<HubspotConfig>;
}
interface Provider {
  id: string;
  name: string;
  category: string;
  status: 'available' | 'coming_soon';
  description: string;
  connection: Connection | null;
  zapierHooks?: number;
}
interface Log {
  id: string;
  event: string;
  status: string;
  detail: string | null;
  createdAt: string;
}

export default function IntegrationsPage() {
  const { workspace } = useSession();
  const allowed = can(workspace.role, 'integration:manage');
  const [providers, setProviders] = useState<Provider[]>([]);

  const load = useCallback(async () => {
    if (allowed)
      setProviders((await api<{ integrations: Provider[] }>('/v1/integrations')).integrations);
  }, [allowed]);
  useEffect(() => {
    void load();
  }, [load, workspace.id]);

  const hubspot = providers.find((p) => p.id === 'hubspot');
  const zapier = providers.find((p) => p.id === 'zapier');
  const soon = providers.filter((p) => p.status === 'coming_soon');

  return (
    <div className="max-w-4xl">
      <IntegrationsHeader />
      {!allowed ? (
        <p className="text-sm">Only admins can manage integrations.</p>
      ) : (
        <div className="space-y-6">
          {hubspot && <HubspotCard p={hubspot} onChange={load} />}
          {zapier && (
            <section className="rounded-lg border border-border p-4" aria-labelledby="zapier-h">
              <div className="flex items-center gap-2">
                <h2 id="zapier-h" className="text-lg font-semibold">
                  Zapier
                </h2>
                <Badge tone={zapier.zapierHooks ? 'success' : 'neutral'}>
                  {zapier.zapierHooks
                    ? `${zapier.zapierHooks} active Zap trigger${zapier.zapierHooks === 1 ? '' : 's'}`
                    : 'Not in use'}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-slate-600">{zapier.description}</p>
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm">
                <li>
                  Create an{' '}
                  <Link
                    href="/app/integrations/api-keys"
                    className="text-primary underline underline-offset-2"
                  >
                    API key
                  </Link>{' '}
                  with the <code className="rounded bg-slate-100 px-1">webhooks:write</code> scope.
                </li>
                <li>In Zapier, pick a ClickThrough trigger and paste the key when asked.</li>
                <li>
                  Zap triggers appear under{' '}
                  <Link
                    href="/app/integrations/webhooks"
                    className="text-primary underline underline-offset-2"
                  >
                    Webhooks
                  </Link>{' '}
                  with their delivery log.
                </li>
              </ol>
            </section>
          )}
          {soon.length > 0 && (
            <section aria-labelledby="soon-h">
              <h2 id="soon-h" className="mb-2 text-lg font-semibold">
                Coming soon
              </h2>
              <ul className="grid gap-3 sm:grid-cols-2">
                {soon.map((p) => (
                  <li key={p.id} className="rounded-lg border border-border p-3">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{p.name}</span>
                      <span className="text-xs text-slate-600">{p.category}</span>
                    </div>
                    <p className="mt-1 text-sm text-slate-600">{p.description}</p>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-sm text-slate-600">
                Until then, webhooks and Zapier can send the same events anywhere.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

const toLines = (m: Record<string, string> = {}) =>
  Object.entries(m)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
const fromLines = (s: string) =>
  Object.fromEntries(
    s
      .split('\n')
      .map((l) => l.split('=').map((x) => x.trim()))
      .filter((p) => p.length === 2 && p[0] && p[1]),
  ) as Record<string, string>;

function HubspotCard({ p, onChange }: { p: Provider; onChange: () => Promise<void> }) {
  const c = p.connection;
  const [token, setToken] = useState('');
  const [events, setEvents] = useState<string[]>(c?.config.events ?? [...HUBSPOT_SYNC_EVENTS]);
  const [notes, setNotes] = useState(c?.config.createNotes ?? true);
  const [map, setMap] = useState(toLines(c?.config.fieldMap));
  const [logs, setLogs] = useState<Log[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (c) void api<{ logs: Log[] }>('/v1/integrations/hubspot/logs').then((r) => setLogs(r.logs));
  }, [c]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(ok);
      setToken('');
      await onChange();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }
  const config = { events, createNotes: notes, fieldMap: fromLines(map) };
  const save = () =>
    run(
      () =>
        api('/v1/integrations/hubspot', {
          method: 'PUT',
          body: { ...(token ? { credentials: { accessToken: token } } : {}), config },
        }),
      c ? 'Settings saved.' : 'HubSpot connected.',
    );

  return (
    <section className="rounded-lg border border-border p-4" aria-labelledby="hubspot-h">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="hubspot-h" className="text-lg font-semibold">
          HubSpot
        </h2>
        {c ? (
          <Badge tone={!c.active ? 'neutral' : c.status === 'error' ? 'danger' : 'success'}>
            {!c.active ? 'Off' : c.status === 'error' ? 'Needs attention' : 'Connected'}
          </Badge>
        ) : (
          <Badge>Not connected</Badge>
        )}
        {c?.account && <span className="text-sm text-slate-600">{c.account}</span>}
      </div>
      <p className="mt-1 text-sm text-slate-600">{p.description}</p>
      {c?.lastError && (
        <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{c.lastError}</p>
      )}
      {c?.lastSyncAt && (
        <p className="mt-1 text-xs text-slate-600">Last sync {fmtDate(c.lastSyncAt)}</p>
      )}

      <form
        className="mt-4 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="max-w-md">
          <Label htmlFor="hs-token">
            {c ? 'Replace access token' : 'Private app access token'}
          </Label>
          <Input
            id="hs-token"
            type="password"
            autoComplete="off"
            required={!c}
            value={token}
            placeholder={c ? 'Leave blank to keep the current token' : 'pat-…'}
            onChange={(e) => setToken(e.target.value)}
          />
          <p className="mt-1 text-xs text-slate-600">
            In HubSpot, create a private app with the crm.objects.contacts.write and
            crm.schemas.contacts.write scopes. The token is stored encrypted.
          </p>
        </div>
        <fieldset>
          <legend className="text-sm font-medium">Sync on</legend>
          <div className="mt-1 space-y-1">
            {HUBSPOT_SYNC_EVENTS.map((ev) => (
              <label key={ev} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={events.includes(ev)}
                  onChange={(e) =>
                    setEvents((x) => (e.target.checked ? [...x, ev] : x.filter((y) => y !== ev)))
                  }
                />
                {WEBHOOK_EVENT_DESCRIPTIONS[ev]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
          Add a note to the contact when they complete a video
        </label>
        <div className="max-w-md">
          <Label htmlFor="hs-map">Field mapping</Label>
          <textarea
            id="hs-map"
            rows={3}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm"
            placeholder={'company=company\nrole=jobtitle'}
            value={map}
            onChange={(e) => setMap(e.target.value)}
          />
          <p className="mt-1 text-xs text-slate-600">
            One per line: viewer attribute = HubSpot property internal name. Email and name are
            always synced.
          </p>
        </div>
        <FormError message={error} />
        {notice && (
          <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
            {notice}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {c ? 'Save' : 'Connect HubSpot'}
          </Button>
          {c && (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      api('/v1/integrations/hubspot', {
                        method: 'PATCH',
                        body: { active: !c.active },
                      }),
                    c.active ? 'Sync paused.' : 'Sync resumed.',
                  )
                }
              >
                {c.active ? 'Pause sync' : 'Resume sync'}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => api('/v1/integrations/hubspot', { method: 'DELETE' }),
                    'HubSpot disconnected.',
                  )
                }
              >
                Disconnect
              </Button>
            </>
          )}
        </div>
      </form>

      {c && (
        <div className="mt-6">
          <h3 className="mb-2 font-medium">Recent activity</h3>
          {logs.length === 0 ? (
            <p className="text-sm text-slate-600">Nothing synced yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border text-sm">
              {logs.slice(0, 10).map((l) => (
                <li key={l.id} className="flex flex-wrap gap-x-3 px-3 py-2">
                  <span className="tabular-nums text-slate-600">{fmtDate(l.createdAt)}</span>
                  <span className="font-mono text-xs leading-5">{l.event}</span>
                  <span
                    className={
                      l.status === 'success'
                        ? 'text-emerald-800'
                        : l.status === 'skipped'
                          ? 'text-slate-600'
                          : 'text-red-700'
                    }
                  >
                    {l.status}
                  </span>
                  <span className="text-slate-700">{l.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
