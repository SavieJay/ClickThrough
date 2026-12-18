'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BarChart3, Film, Plug, Settings, Users, LogOut } from 'lucide-react';
import { useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const NAV = [
  { href: '/app', label: 'Videos', icon: Film },
  { href: '/app/reports', label: 'Reports', icon: BarChart3 },
  { href: '/app/integrations', label: 'Integrations', icon: Plug },
  { href: '/app/settings/members', label: 'Team', icon: Users },
  { href: '/app/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { me, workspace, switchWorkspace, logout } = useSession();
  const pathname = usePathname();
  // The editor is a full-screen workspace of its own.
  if (/^\/app\/videos\/[^/]+\/edit$/.test(pathname))
    return (
      <main id="main" className="h-screen">
        {children}
      </main>
    );
  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:p-2">
        Skip to content
      </a>
      <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-muted/50 p-4">
        <div className="mb-6 text-lg font-bold text-primary">ClickThrough</div>
        <label htmlFor="ws-switch" className="mb-1 text-xs font-medium text-muted-foreground">
          Workspace
        </label>
        <select
          id="ws-switch"
          className="mb-6 h-9 rounded-lg border border-border bg-background px-2 text-sm"
          value={workspace.id}
          onChange={(e) => switchWorkspace(e.target.value)}
        >
          {me.workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <nav aria-label="Main" className="flex flex-col gap-1">
          {NAV.map(({ href, label, icon: Icon }) => {
            // The most specific matching entry wins (/app/settings vs /app/settings/members).
            const matches = (h: string) =>
              pathname === h || (h !== '/app' && pathname.startsWith(`${h}/`));
            const active =
              matches(href) && !NAV.some((n) => n.href.length > href.length && matches(n.href));
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted',
                  active && 'bg-background font-medium shadow-sm',
                )}
              >
                <Icon className="h-4 w-4" aria-hidden /> {label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto flex flex-col gap-2 border-t border-border pt-4 text-sm">
          <span className="truncate text-muted-foreground">{me.user.email}</span>
          <Button variant="ghost" size="sm" className="justify-start" onClick={() => void logout()}>
            <LogOut className="h-4 w-4" aria-hidden /> Sign out
          </Button>
        </div>
      </aside>
      <main id="main" className="flex-1 overflow-auto p-8">
        {children}
      </main>
    </div>
  );
}
