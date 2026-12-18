'use client';

import { useEffect, useState } from 'react';
import { API_URL, api } from '@/lib/api';
import { buttonVariants } from '@/components/ui/button';

const LABELS: Record<string, string> = {
  google: 'Continue with Google',
  microsoft: 'Continue with Microsoft',
};

export function OAuthButtons() {
  const [providers, setProviders] = useState<string[]>([]);
  useEffect(() => {
    api<string[]>('/v1/auth/oauth/providers')
      .then(setProviders)
      .catch(() => setProviders([]));
  }, []);
  if (providers.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {providers.map((p) => (
        <a
          key={p}
          href={`${API_URL}/v1/auth/oauth/${p}`}
          className={buttonVariants({ variant: 'outline' })}
        >
          {LABELS[p] ?? p}
        </a>
      ))}
      <div className="my-2 flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
      </div>
    </div>
  );
}
