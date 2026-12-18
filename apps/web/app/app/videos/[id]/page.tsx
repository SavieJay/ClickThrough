'use client';

import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, BarChart3, Pencil } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDuration, type Video } from '@/lib/types';
import { StatusBadge } from '@/components/library/status-badge';
import { Preview } from '@/components/library/preview';
import { Button, buttonVariants } from '@/components/ui/button';

export default function VideoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [video, setVideo] = useState<Video | null>(null);
  const load = useCallback(async () => setVideo(await api<Video>(`/v1/videos/${id}`)), [id]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!video || (video.status !== 'processing' && video.status !== 'uploading')) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [video, load]);

  if (!video) return <p role="status">Loading…</p>;
  return (
    <div className="max-w-4xl">
      <Link
        href="/app"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden /> Videos
      </Link>
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-semibold">{video.title}</h1>
        <StatusBadge status={video.status} />
        <Link
          href={`/app/videos/${id}/analytics`}
          className={buttonVariants({ variant: 'outline', className: 'ml-auto' })}
        >
          <BarChart3 className="h-4 w-4" aria-hidden /> Analytics
        </Link>
        <Link href={`/app/videos/${id}/edit`} className={buttonVariants()}>
          <Pencil className="h-4 w-4" aria-hidden /> Edit interactions
        </Link>
      </div>
      <div className="mt-6 overflow-hidden rounded-lg border border-border">
        {video.playback ? (
          <Preview source={video.playback} title={video.title} />
        ) : (
          <div
            className="flex aspect-video items-center justify-center bg-muted text-muted-foreground"
            role="status"
          >
            {video.status === 'failed'
              ? `Processing failed: ${video.statusMessage ?? 'unknown error'}`
              : 'Processing…'}
          </div>
        )}
      </div>
      <dl className="mt-6 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-muted-foreground">Duration</dt>
          <dd>{formatDuration(video.durationSec)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Source</dt>
          <dd className="capitalize">{video.sourceType}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Resolution</dt>
          <dd>{video.width && video.height ? `${video.width}×${video.height}` : '—'}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Captions</dt>
          <dd>
            {video.captionTracks.length
              ? video.captionTracks.map((c) => c.label).join(', ')
              : 'None'}
          </dd>
        </div>
      </dl>
      {video.status === 'failed' && (
        <Button
          className="mt-6"
          variant="outline"
          onClick={() => void api(`/v1/videos/${id}/reprocess`, { method: 'POST' }).then(load)}
        >
          Retry processing
        </Button>
      )}
    </div>
  );
}
