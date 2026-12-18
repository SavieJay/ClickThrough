import type { VideoStatus } from '@clickthrough/shared';
import { Badge } from '@/components/ui/badge';

const MAP: Record<
  VideoStatus,
  { tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; label: string }
> = {
  draft: { tone: 'neutral', label: 'Draft' },
  uploading: { tone: 'info', label: 'Uploading' },
  processing: { tone: 'warning', label: 'Processing' },
  ready: { tone: 'success', label: 'Ready' },
  failed: { tone: 'danger', label: 'Failed' },
};

export function StatusBadge({ status }: { status: VideoStatus }) {
  const m = MAP[status];
  return <Badge tone={m.tone}>{m.label}</Badge>;
}
