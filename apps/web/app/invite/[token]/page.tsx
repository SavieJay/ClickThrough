'use client';

import { use, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FormError } from '@/components/auth/field';

interface InviteInfo {
  email: string;
  role: string;
  workspace: { id: string; name: string };
  hasAccount: boolean;
}

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const router = useRouter();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    api<InviteInfo>(`/v1/invitations/token/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch(() => setError('This invitation is invalid or has expired.'));
  }, [token]);

  async function accept(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    try {
      // If already signed in, fetch the CSRF token first.
      await api<{ csrfToken: string }>('/v1/auth/me')
        .then((m) => setCsrfToken(m.csrfToken))
        .catch(() => undefined);
      await api('/v1/invitations/accept', {
        method: 'POST',
        body: info?.hasAccount ? { token } : { token, name, password },
      });
      router.push('/app');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted px-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Join {info?.workspace.name ?? 'workspace'}</CardTitle>
          {info && (
            <CardDescription>
              Invitation for {info.email} as {info.role}.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <FormError message={error} />
          {info && info.hasAccount && (
            <>
              <Button onClick={() => void accept()}>Accept invitation</Button>
              <p className="text-sm text-muted-foreground">
                Not signed in?{' '}
                <Link className="text-primary hover:underline" href="/login">
                  Sign in as {info.email}
                </Link>{' '}
                and open this link again.
              </p>
            </>
          )}
          {info && !info.hasAccount && (
            <form onSubmit={accept} className="flex flex-col gap-4">
              <Field id="name" label="Your name" value={name} onChange={setName} required />
              <Field
                id="password"
                label="Choose a password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={setPassword}
                minLength={10}
                required
              />
              <Button type="submit">Create account and join</Button>
            </form>
          )}
          {!info && !error && <p role="status">Loading…</p>}
          {error && !info && (
            <Link href="/" className={buttonVariants({ variant: 'outline' })}>
              Go home
            </Link>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
