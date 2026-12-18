'use client';

import { useCallback, useEffect, useState } from 'react';
import { API_SCOPES, can } from '@clickthrough/shared';
import { api, API_URL, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/auth/field';
import { fmtDate } from '@/components/reports/common';
import { IntegrationsHeader, OneTimeSecret } from '@/components/integrations/tabs';

interface Key {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  createdAt: string;
}

const SCOPE_HELP: Record<string, string> = {
  'videos:read': 'List and read videos and their elements; download LMS packages',
  'videos:write': 'Import, edit, publish and delete videos',
  'viewers:read': 'Read identified viewers and their reports',
  'viewers:write': 'Export, anonymise and erase viewer data',
  'reports:read': 'Read dashboards and session reports',
  'exports:write': 'Download CSVs and manage scheduled exports',
  'webhooks:write': 'Manage webhooks (needed for Zapier)',
};

export default function ApiKeysPage() {
  const { workspace } = useSession();
  const allowed = can(workspace.role, 'apikey:manage');
  const [keys, setKeys] = useState<Key[]>([]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['videos:read', 'reports:read']);
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (allowed) setKeys(await api<Key[]>('/v1/api-keys'));
  }, [allowed]);
  useEffect(() => {
    void load();
  }, [load, workspace.id]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  }

  return (
    <div className="max-w-4xl">
      <IntegrationsHeader />
      {!allowed ? (
        <p className="text-sm">Only admins can manage API keys.</p>
      ) : (
        <>
          <p className="mb-4 max-w-2xl text-sm text-slate-600">
            API keys give scripts and services access to this workspace. Send them as{' '}
            <code className="rounded bg-slate-100 px-1">Authorization: Bearer ctk_…</code>. The full
            reference is the{' '}
            <a
              className="text-primary underline"
              href={`${API_URL}/v1/openapi.json`}
              target="_blank"
              rel="noreferrer"
            >
              OpenAPI document
            </a>
            .
          </p>
          {created && (
            <OneTimeSecret
              label="Your new API key"
              value={created}
              onDone={() => setCreated(null)}
            />
          )}
          <FormError message={error} />
          <section className="mb-8">
            <h2 className="mb-2 text-lg font-semibold">Keys</h2>
            {keys.length === 0 ? (
              <p className="text-sm text-slate-600">No API keys yet.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-slate-600">
                  <tr>
                    <th className="py-2 font-medium">Name</th>
                    <th className="py-2 font-medium">Key</th>
                    <th className="py-2 font-medium">Scopes</th>
                    <th className="py-2 font-medium">Last used</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id} className="border-t border-border align-top">
                      <td className="py-2">{k.name}</td>
                      <td className="py-2 font-mono text-xs">{k.prefix}…</td>
                      <td className="py-2 text-xs">{k.scopes.join(', ')}</td>
                      <td className="py-2">{k.lastUsedAt ? fmtDate(k.lastUsedAt) : 'Never'}</td>
                      <td className="py-2 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            void run(() => api(`/v1/api-keys/${k.id}`, { method: 'DELETE' }))
                          }
                        >
                          Revoke<span className="sr-only"> {k.name}</span>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="rounded-lg border border-border p-4">
            <h2 className="mb-3 text-lg font-semibold">New API key</h2>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const r = await api<{ key: string }>('/v1/api-keys', {
                    method: 'POST',
                    body: { name, scopes },
                  });
                  setCreated(r.key);
                  setName('');
                });
              }}
            >
              <div className="max-w-sm">
                <Label htmlFor="key-name">Name</Label>
                <Input
                  id="key-name"
                  required
                  value={name}
                  placeholder="e.g. Data warehouse sync"
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <fieldset>
                <legend className="text-sm font-medium">Scopes</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {API_SCOPES.map((s) => (
                    <label key={s} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={scopes.includes(s)}
                        onChange={(e) =>
                          setScopes((x) =>
                            e.target.checked ? [...x, s] : x.filter((y) => y !== s),
                          )
                        }
                      />
                      <span>
                        <span className="font-mono text-xs">{s}</span>
                        <span className="block text-xs text-slate-600">{SCOPE_HELP[s]}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <Button type="submit" disabled={!scopes.length}>
                Create key
              </Button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
