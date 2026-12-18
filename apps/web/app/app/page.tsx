'use client';

import { useSession } from '@/lib/session';

export default function VideosPage() {
  const { workspace } = useSession();
  return (
    <div>
      <h1 className="text-2xl font-semibold">Videos</h1>
      <p className="mt-2 text-muted-foreground">
        Your video library for {workspace.name} will appear here.
      </p>
    </div>
  );
}
