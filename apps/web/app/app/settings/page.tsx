'use client';

import { useEffect, useState } from 'react';
import { can } from '@clickthrough/shared';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/auth/field';
import { SettingsHeader } from '@/components/settings/settings-header';

interface Workspace {
  id: string;
  name: string;
  retentionDays: number | null;
}

export default function SettingsPage() {
  const { workspace, refresh } = useSession();
  const editable = can(workspace.role, 'workspace:update');
  const [name, setName] = useState('');
  const [keep, setKeep] = useState<'forever' | 'limit'>('forever');
  const [days, setDays] = useState(365);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void api<Workspace>('/v1/workspace').then((w) => {
      setName(w.name);
      setKeep(w.retentionDays ? 'limit' : 'forever');
      setDays(w.retentionDays ?? 365);
    });
  }, [workspace.id]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    try {
      await api('/v1/workspace', {
        method: 'PATCH',
        body: { name, retentionDays: keep === 'limit' ? days : null },
      });
      await refresh();
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    }
  }

  return (
    <div className="max-w-2xl">
      <SettingsHeader />
      <form onSubmit={save} className="space-y-6">
        <FormError message={error} />
        <div>
          <Label htmlFor="ws-name">Workspace name</Label>
          <Input
            id="ws-name"
            value={name}
            disabled={!editable}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </div>
        <fieldset disabled={!editable}>
          <legend className="text-sm font-medium">Viewer data retention</legend>
          <p className="mt-1 text-sm text-slate-600">
            Sessions, answers, events and recordings older than this are deleted automatically every
            night, along with viewers who have no sessions left. Raw player events are kept for at
            most 13 months either way.
          </p>
          <div className="mt-3 space-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="keep"
                checked={keep === 'forever'}
                onChange={() => setKeep('forever')}
              />
              Keep until deleted
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="keep"
                checked={keep === 'limit'}
                onChange={() => setKeep('limit')}
              />
              Delete after
              <Input
                aria-label="Retention in days"
                type="number"
                min={1}
                max={3650}
                className="w-24"
                value={days}
                disabled={keep !== 'limit'}
                onChange={(e) => setDays(Number(e.target.value))}
              />
              days
            </label>
          </div>
        </fieldset>
        {editable && (
          <div className="flex items-center gap-3">
            <Button type="submit">Save</Button>
            {saved && (
              <span role="status" className="text-sm text-emerald-800">
                Saved
              </span>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
