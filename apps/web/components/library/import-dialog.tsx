'use client';

import { useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormError } from '@/components/auth/field';
import { api, ApiError } from '@/lib/api';

export function ImportDialog({
  open,
  onClose,
  folderId,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  folderId: string | null;
  onImported: () => void;
}) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/videos/import', {
        method: 'POST',
        body: { url, title: title || undefined, folderId },
      });
      setUrl('');
      setTitle('');
      onImported();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Import from a link">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FormError message={error} />
        <div className="flex flex-col gap-2">
          <Label htmlFor="import-url">Video URL</Label>
          <Input
            id="import-url"
            type="url"
            required
            placeholder="https://youtube.com/watch?v=… or a .mp4 / .m3u8 link"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            YouTube, Vimeo and Wistia play through their own players. Direct MP4 links are copied
            and transcoded; HLS (.m3u8) links stream from their source.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="import-title">Title (optional)</Label>
          <Input id="import-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Importing…' : 'Import'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
