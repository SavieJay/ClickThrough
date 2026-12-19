'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, setCsrfToken, setWorkspaceId, storedWorkspaceId } from './api';

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  role: 'owner' | 'admin' | 'editor' | 'viewer';
}
interface Me {
  user: { id: string; email: string; name: string | null };
  csrfToken: string;
  workspaces: WorkspaceSummary[];
}
interface SessionValue {
  me: Me;
  workspace: WorkspaceSummary;
  switchWorkspace: (id: string) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession must be used inside <SessionProvider>');
  return v;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [workspaceId, setWs] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api<Me>('/v1/auth/me');
      setCsrfToken(data.csrfToken);
      // After SSO the API redirects to /app?workspace=<id>; otherwise use the last one.
      const fromUrl = new URLSearchParams(window.location.search).get('workspace');
      const stored = storedWorkspaceId();
      const ws =
        data.workspaces.find((w) => w.id === fromUrl) ??
        data.workspaces.find((w) => w.id === stored) ??
        data.workspaces[0];
      if (ws) setWorkspaceId(ws.id);
      setWs(ws?.id ?? null);
      setMe(data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) router.replace('/login');
      else throw err;
    }
  }, [router]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (me && !workspaceId) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="text-xl font-semibold">No workspace access</h1>
        <p className="max-w-sm text-sm text-slate-600">
          Your account isn&apos;t an active member of any workspace. Ask a workspace admin to invite
          you or restore your access.
        </p>
        <button
          type="button"
          className="text-sm underline"
          onClick={() =>
            void api('/v1/auth/logout', { method: 'POST' }).finally(() => router.replace('/login'))
          }
        >
          Sign out
        </button>
      </main>
    );
  }
  if (!me || !workspaceId) {
    return (
      <div
        className="flex min-h-screen items-center justify-center text-muted-foreground"
        role="status"
      >
        Loading…
      </div>
    );
  }
  const workspace = me.workspaces.find((w) => w.id === workspaceId)!;
  return (
    <SessionContext.Provider
      value={{
        me,
        workspace,
        refresh,
        switchWorkspace: (id) => {
          setWorkspaceId(id);
          setWs(id);
        },
        logout: async () => {
          await api('/v1/auth/logout', { method: 'POST' });
          router.replace('/login');
        },
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}
