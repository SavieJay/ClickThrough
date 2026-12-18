'use client';

import { useEffect, useState } from 'react';
import type { PlayerManifest } from '@clickthrough/shared';
import { Dialog } from '@/components/ui/dialog';
import { api, ApiError } from '@/lib/api';
import { PlayerView } from '@/components/player/player-view';

/** Plays the current draft with the real player. Answers are graded locally; nothing is tracked. */
export function PreviewDialog({
  open,
  onClose,
  videoId,
  flush,
}: {
  open: boolean;
  onClose: () => void;
  videoId: string;
  flush: () => Promise<void>;
}) {
  const [manifest, setManifest] = useState<PlayerManifest | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setManifest(null);
    setError(null);
    void flush()
      .then(() => api<PlayerManifest>(`/v1/videos/${videoId}/preview-manifest`))
      .then(
        (m) => live && setManifest(m),
        (e) => live && setError(e instanceof ApiError ? e.message : 'Could not load the preview'),
      );
    return () => {
      live = false;
    };
  }, [open, videoId, flush]);
  return (
    <Dialog open={open} onClose={onClose} title="Preview" className="max-w-5xl">
      <p className="mb-3 text-xs text-muted-foreground">
        This is how viewers will see the latest saved version. Responses in preview are not
        recorded.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="aspect-video w-full overflow-hidden rounded-lg bg-black">
        {manifest && <PlayerView manifest={manifest} preview className="h-full w-full" />}
      </div>
    </Dialog>
  );
}
