'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, apiUrl, ApiError } from '@/lib/api';
import { useFlags } from '@/lib/flags';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FormError } from '@/components/auth/field';
import { OAuthButtons } from '@/components/auth/oauth-buttons';

/** Messages for errors the API sends back when it redirects to /login. */
const REDIRECT_ERRORS: Record<string, string> = {
  sso_required: 'Your organization requires single sign-on. Choose “Sign in with SSO”.',
  sso_domain: 'Your identity provider cannot sign you in to that workspace with this email.',
  sso_inactive: 'Your access has been removed. Contact your workspace admin.',
  sso_config: 'Single sign-on is not set up correctly. Contact your workspace admin.',
  sso_failed: 'Single sign-on did not complete. Please try again.',
};

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ssoUrl, setSsoUrl] = useState<string | null>(null);
  const [ssoMode, setSsoMode] = useState(false);
  const flags = useFlags();

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const code = q.get('error');
    // Only fixed messages: the query string is attacker-controlled.
    if (code) setError(REDIRECT_ERRORS[code] ?? 'Sign-in failed');
  }, []);

  async function startSso(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ startUrl: string }>(
        `/v1/auth/sso/discover?email=${encodeURIComponent(email)}`,
      );
      window.location.assign(r.startUrl);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404
          ? 'Single sign-on is not set up for this email domain.'
          : 'Something went wrong',
      );
      setBusy(false);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/login', { method: 'POST', body: { email, password } });
      router.push('/app');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'sso_required') {
        const d = err.details as { startUrl?: string } | undefined;
        setSsoUrl(d?.startUrl?.startsWith(apiUrl()) ? d.startUrl : null);
      }
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle>Sign in</CardTitle>
        <CardDescription>Welcome back to ClickThrough.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {ssoMode ? (
          <form onSubmit={startSso} className="flex flex-col gap-4">
            <FormError message={error} />
            <Field
              id="sso-email"
              label="Work email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={setEmail}
              required
            />
            <Button type="submit" disabled={busy}>
              {busy ? 'Redirecting…' : 'Continue with SSO'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setSsoMode(false)}>
              Back to password sign-in
            </Button>
          </form>
        ) : (
          <>
            <OAuthButtons />
            {flags?.sso && (
              <Button type="button" variant="outline" onClick={() => setSsoMode(true)}>
                Sign in with SSO
              </Button>
            )}
            <form onSubmit={onSubmit} className="flex flex-col gap-4">
              <FormError message={error} />
              {ssoUrl && (
                <a href={ssoUrl} className="text-sm font-medium underline">
                  Continue with single sign-on
                </a>
              )}
              <Field
                id="email"
                label="Email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={setEmail}
                required
              />
              <Field
                id="password"
                label="Password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={setPassword}
                required
              />
              <Button type="submit" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </Button>
            </form>
          </>
        )}
        <p className="text-center text-sm text-muted-foreground">
          New here?{' '}
          <Link href="/signup" className="text-primary hover:underline">
            Create an account
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
