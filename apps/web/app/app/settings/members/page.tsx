'use client';

import { useCallback, useEffect, useState } from 'react';
import { can, ROLES, type Role } from '@clickthrough/shared';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/auth/field';
import { Badge } from '@/components/ui/badge';

interface Member {
  id: string;
  role: Role;
  active: boolean;
  provisionedBy: 'invite' | 'sso' | 'scim';
  user: { id: string; email: string; name: string | null };
}
interface Invitation {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
}

export default function MembersPage() {
  const { workspace, me } = useSession();
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [error, setError] = useState<string | null>(null);
  const canInvite = can(workspace.role, 'member:invite');

  const load = useCallback(async () => {
    setMembers(await api<Member[]>('/v1/members'));
    if (canInvite) setInvites(await api<Invitation[]>('/v1/invitations'));
  }, [canInvite]);

  useEffect(() => {
    void load();
  }, [load, workspace.id]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    }
  }

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold">Team</h1>
      <FormError message={error} />
      <table className="mt-6 w-full text-sm">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="py-2 font-medium">Member</th>
            <th className="py-2 font-medium">Role</th>
            <th className="py-2" />
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.id} className="border-t border-border">
              <td className="py-2">
                {m.user.name ?? m.user.email}
                <div className="text-xs text-muted-foreground">{m.user.email}</div>
                <div className="mt-1 flex gap-1">
                  {!m.active && <Badge tone="danger">Deactivated</Badge>}
                  {m.provisionedBy === 'sso' && <Badge tone="info">Joined with SSO</Badge>}
                  {m.provisionedBy === 'scim' && <Badge tone="info">Provisioned by SCIM</Badge>}
                </div>
              </td>
              <td className="py-2">
                {can(workspace.role, 'member:update') && m.user.id !== me.user.id ? (
                  <select
                    aria-label={`Role for ${m.user.email}`}
                    className="h-8 rounded-lg border border-border px-2"
                    value={m.role}
                    onChange={(e) =>
                      void run(() =>
                        api(`/v1/members/${m.id}`, {
                          method: 'PATCH',
                          body: { role: e.target.value },
                        }),
                      )
                    }
                  >
                    {ROLES.map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                ) : (
                  m.role
                )}
              </td>
              <td className="py-2 text-right">
                {can(workspace.role, 'member:remove') && m.user.id !== me.user.id && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void run(() => api(`/v1/members/${m.id}`, { method: 'DELETE' }))}
                  >
                    Remove
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {canInvite && (
        <section className="mt-10">
          <h2 className="text-lg font-semibold">Invite people</h2>
          <form
            className="mt-3 flex items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await api('/v1/invitations', { method: 'POST', body: { email, role } });
                setEmail('');
              });
            }}
          >
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor="invite-email">Email</Label>
              <Input
                id="invite-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="invite-role">Role</Label>
              <select
                id="invite-role"
                className="h-9 rounded-lg border border-border px-2 text-sm"
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
              >
                {ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </div>
            <Button type="submit">Send invite</Button>
          </form>
          {invites.length > 0 && (
            <ul className="mt-4 divide-y divide-border text-sm">
              {invites.map((i) => (
                <li key={i.id} className="flex items-center justify-between py-2">
                  <span>
                    {i.email} · {i.role}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void run(() => api(`/v1/invitations/${i.id}`, { method: 'DELETE' }))
                    }
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
