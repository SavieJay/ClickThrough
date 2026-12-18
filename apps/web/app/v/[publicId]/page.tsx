import type { Metadata } from 'next';
import { PlayerView } from '@/components/player/player-view';
import { playerParams } from '@/lib/player-params';

export const metadata: Metadata = { title: 'Interactive video', robots: { index: false } };

export default async function HostedPlayerPage({
  params,
  searchParams,
}: {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { publicId } = await params;
  const p = playerParams(await searchParams);
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-neutral-950 p-4 sm:p-8">
      <div className="aspect-video w-full max-w-5xl overflow-hidden rounded-xl shadow-2xl">
        <PlayerView publicId={publicId} {...p} className="h-full w-full" />
      </div>
    </main>
  );
}
