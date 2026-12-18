'use client';

import { useRef, useState } from 'react';
import { ALLOWED_UPLOAD_TYPES } from '@clickthrough/shared';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { uploadVideo } from '@/lib/upload';
import { ApiError } from '@/lib/api';

const ACCEPT = Object.entries(ALLOWED_UPLOAD_TYPES)
  .flatMap(([type, exts]) => [type, ...exts])
  .join(',');

interface Item {
  file: File;
  progress: number;
  status: 'queued' | 'uploading' | 'done' | 'error';
  error?: string;
}

export function UploadDialog({
  open,
  onClose,
  folderId,
  onUploaded,
}: {
  open: boolean;
  onClose: () => void;
  folderId: string | null;
  onUploaded: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const busy = items.some((i) => i.status === 'uploading');

  function update(idx: number, patch: Partial<Item>) {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  }

  async function start(files: File[]) {
    const offset = items.length;
    setItems((prev) => [
      ...prev,
      ...files.map((file) => ({ file, progress: 0, status: 'queued' as const })),
    ]);
    abort.current = new AbortController();
    for (const [i, file] of files.entries()) {
      const idx = offset + i;
      update(idx, { status: 'uploading' });
      try {
        await uploadVideo(file, {
          folderId,
          signal: abort.current.signal,
          onProgress: (p) => update(idx, { progress: p }),
        });
        update(idx, { status: 'done', progress: 1 });
        onUploaded();
      } catch (err) {
        update(idx, {
          status: 'error',
          error: err instanceof ApiError ? err.message : (err as Error).message,
        });
      }
    }
  }

  return (
    <Dialog
      open={open}
      title="Upload videos"
      onClose={() => {
        abort.current?.abort();
        setItems([]);
        onClose();
      }}
    >
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void start([...e.dataTransfer.files]);
        }}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-center text-sm ${dragging ? 'border-primary bg-primary/5' : 'border-border'}`}
      >
        <span className="font-medium">Drop video files here or click to browse</span>
        <span className="mt-1 text-muted-foreground">
          MP4, MOV, WebM, MKV or AVI. Interrupted uploads resume.
        </span>
        <input
          type="file"
          accept={ACCEPT}
          multiple
          className="sr-only"
          onChange={(e) => {
            if (e.target.files) void start([...e.target.files]);
            e.target.value = '';
          }}
        />
      </label>
      {items.length > 0 && (
        <ul className="mt-4 flex flex-col gap-3" aria-live="polite">
          {items.map((it, i) => (
            <li key={i} className="text-sm">
              <div className="flex justify-between gap-2">
                <span className="truncate">{it.file.name}</span>
                <span className="shrink-0 text-muted-foreground">
                  {it.status === 'error'
                    ? 'Failed'
                    : it.status === 'done'
                      ? 'Uploaded — processing'
                      : `${Math.round(it.progress * 100)}%`}
                </span>
              </div>
              <div
                className="mt-1 h-1.5 overflow-hidden rounded bg-muted"
                role="progressbar"
                aria-label={`Upload progress for ${it.file.name}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(it.progress * 100)}
              >
                <div
                  className={`h-full ${it.status === 'error' ? 'bg-destructive' : 'bg-primary'}`}
                  style={{ width: `${Math.round(it.progress * 100)}%` }}
                />
              </div>
              {it.error && <p className="mt-1 text-xs text-destructive">{it.error}</p>}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-6 flex justify-end">
        <Button variant="outline" onClick={() => (busy ? abort.current?.abort() : onClose())}>
          {busy ? 'Cancel' : 'Done'}
        </Button>
      </div>
    </Dialog>
  );
}
