'use client';

import { useEffect, useState } from 'react';
import { Check, Copy, Download, Upload } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api, apiText, ApiError } from '@/lib/api';
import type { Video } from '@/lib/types';
import { useEditor } from './store';
import { LmsExport } from './lms-export';

function CopyField({
  label,
  value,
  multiline,
}: {
  label: string;
  value: string;
  multiline?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const id = `copy-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      <div className="flex gap-1">
        {multiline ? (
          <textarea
            id={id}
            readOnly
            rows={3}
            className="flex-1 rounded-md border border-border bg-muted px-2 py-1 font-mono text-xs"
            value={value}
          />
        ) : (
          <input
            id={id}
            readOnly
            className="h-8 flex-1 rounded-md border border-border bg-muted px-2 font-mono text-xs"
            value={value}
          />
        )}
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={`Copy ${label}`}
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </Button>
      </div>
    </div>
  );
}

export function ShareDialog({
  open,
  onClose,
  video,
  onChanged,
  flush,
}: {
  open: boolean;
  onClose: () => void;
  video: Video;
  onChanged: (v: Partial<Video>) => void;
  flush: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [csvMsg, setCsvMsg] = useState<string | null>(null);
  const errorCount = useEditor((s) => s.branchIssues.filter((i) => i.level === 'error').length);
  const [customOrigin, setCustomOrigin] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    // Share links use the workspace's custom player domain once it is live.
    api<{ shareOrigin?: string }>('/v1/workspace')
      .then((ws) => setCustomOrigin(ws.shareOrigin?.startsWith('https://') ? ws.shareOrigin : null))
      .catch(() => setCustomOrigin(null));
  }, [open]);
  const origin = customOrigin ?? (typeof window === 'undefined' ? '' : window.location.origin);
  const url = `${origin}/v/${video.publicId}`;
  const iframe = `<iframe src="${origin}/embed/${video.publicId}" width="640" height="360" style="border:0;aspect-ratio:16/9;width:100%;height:auto" allow="autoplay; fullscreen; microphone; camera" allowfullscreen title="${video.title.replace(/"/g, '&quot;')}"></iframe>`;
  const script = `<div data-clickthrough-id="${video.publicId}"></div>\n<script src="${origin}/embed.js" async></script>`;

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      await flush();
      if (video.published) {
        await api(`/v1/videos/${video.id}/unpublish`, { method: 'POST' });
        onChanged({ published: false });
      } else {
        await api(`/v1/videos/${video.id}/publish`, { method: 'POST' });
        onChanged({ published: true });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const personalize = async (file: File) => {
    setCsvMsg(null);
    try {
      if (file.size > 5_000_000) throw new Error('The CSV must be under 5 MB');
      const out = await apiText(`/v1/videos/${video.id}/personalized-links`, {
        csv: await file.text(),
      });
      const blob = new Blob([out], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${video.title.replace(/[^\w-]+/g, '-').slice(0, 60) || 'video'}-links.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      setCsvMsg(`Created ${out.trim().split('\n').length - 1} personalized links.`);
    } catch (e) {
      setCsvMsg(e instanceof Error ? e.message : 'Could not create links');
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Publish & share" className="max-w-xl">
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium">{video.published ? 'Published' : 'Draft'}</p>
            <p className="text-xs text-muted-foreground">
              {video.published
                ? 'Viewers with the link can watch the latest saved version.'
                : 'Publish to make the link and embeds work.'}
            </p>
          </div>
          <Button
            type="button"
            onClick={() => void toggle()}
            disabled={busy || (!video.published && (errorCount > 0 || video.status !== 'ready'))}
            variant={video.published ? 'outline' : 'default'}
          >
            {video.published ? 'Unpublish' : 'Publish'}
          </Button>
        </div>
        {video.status !== 'ready' && (
          <p className="text-xs text-amber-700">The video is still processing.</p>
        )}
        {errorCount > 0 && (
          <p className="text-xs text-red-700">
            Fix {errorCount} branching error(s) before publishing.
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}
        <CopyField label="Share link" value={url} />
        <CopyField label="Iframe embed" value={iframe} multiline />
        <CopyField label="Script embed" value={script} multiline />
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <p className="text-sm font-medium">Personalized links</p>
          <p className="text-xs text-muted-foreground">
            Upload a CSV with an <code>email</code> or <code>external_id</code> column (plus
            optional <code>name</code>, <code>company</code>, …). You&apos;ll get it back with a{' '}
            <code>link</code> column; extra columns are available as merge tags like{' '}
            <code>{'{{viewer.company}}'}</code>.
          </p>
          <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted focus-within:ring-2 focus-within:ring-ring">
            <Upload className="h-4 w-4" /> Upload CSV
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => e.target.files?.[0] && void personalize(e.target.files[0])}
            />
          </label>
          {csvMsg && (
            <p role="status" className="flex items-center gap-1 text-xs">
              <Download className="h-3.5 w-3.5" /> {csvMsg}
            </p>
          )}
        </div>
        <LmsExport videoId={video.id} published={video.published} />
        <p className="text-[11px] text-muted-foreground">
          You can also pass data in the URL: <code>?ct_first_name=Ada&amp;ct_company=Acme</code>.
        </p>
      </div>
    </Dialog>
  );
}

interface Template {
  id: string;
  name: string;
  description: string | null;
  builtin: boolean;
}

export function TemplatesDialog({
  open,
  onClose,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  onApplied: (doc: unknown) => void;
}) {
  const videoId = useEditor((s) => s.videoId);
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void api<Template[]>('/v1/templates').then(
      (t) => live && setTemplates(t),
      () => live && setTemplates([]),
    );
    return () => {
      live = false;
    };
  }, [open]);
  const apply = async (id: string) => {
    setError(null);
    try {
      const doc = await api(`/v1/videos/${videoId}/apply-template`, {
        method: 'POST',
        body: { templateId: id },
      });
      onApplied(doc);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not apply the template');
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Add from a template">
      <p className="mb-3 text-xs text-muted-foreground">
        Template elements are added to this video. Save the video first if you have unsaved changes.
      </p>
      {error && (
        <p role="alert" className="mb-2 text-xs text-red-700">
          {error}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {(templates ?? []).map((t) => (
          <li
            key={t.id}
            className="flex items-center justify-between gap-3 rounded-md border border-border p-3"
          >
            <div>
              <p className="text-sm font-medium">{t.name}</p>
              <p className="text-xs text-muted-foreground">{t.description}</p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => void apply(t.id)}>
              Use
            </Button>
          </li>
        ))}
        {templates === null && <li role="status">Loading…</li>}
      </ul>
    </Dialog>
  );
}
