import type { Metadata } from 'next';
import { PlayerView } from '@/components/player/player-view';
import { playerParams } from '@/lib/player-params';

export const metadata: Metadata = { title: 'Interactive video', robots: { index: false } };

export default async function EmbedPlayerPage({
  params,
  searchParams,
}: {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { publicId } = await params;
  const p = playerParams(await searchParams);
  return (
    <main className="fixed inset-0 bg-black">
      <PlayerView publicId={publicId} embedded {...p} className="h-full w-full" />
    </main>
  );
}
