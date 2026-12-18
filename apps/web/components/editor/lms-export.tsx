'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { LMS_FORMAT_LABELS, LMS_FORMATS, type LmsFormat } from '@clickthrough/shared';
import { Button } from '@/components/ui/button';
import { apiDownload, ApiError } from '@/lib/api';
import { useEditor } from './store';

/** Download a SCORM / xAPI / cmi5 package that plays the published video in an LMS. */
export function LmsExport({ videoId, published }: { videoId: string; published: boolean }) {
  const passing = useEditor((s) => s.doc.settings.passingScore);
  const [format, setFormat] = useState<LmsFormat>('scorm12');
  const [completion, setCompletion] = useState<'watched' | 'passed'>('watched');
  const [mastery, setMastery] = useState<string>(passing === null ? '80' : String(passing));
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    setMsg(null);
    const q = new URLSearchParams({ format, completion });
    if (completion === 'passed') q.set('masteryScore', mastery);
    try {
      await apiDownload(`/v1/videos/${videoId}/lms-export?${q}`, `video-${format}.zip`);
      setMsg('Package downloaded. Upload the zip to your LMS as a new course.');
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'Could not build the package');
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium">LMS package</legend>
      <p className="text-xs text-muted-foreground">
        A small zip that streams this video and reports progress and score to your LMS. Republished
        edits show up without re-uploading.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs">
          Standard
          <select
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            value={format}
            onChange={(e) => setFormat(e.target.value as LmsFormat)}
          >
            {LMS_FORMATS.map((f) => (
              <option key={f} value={f}>
                {LMS_FORMAT_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs">
          Complete when
          <select
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            value={completion}
            onChange={(e) => setCompletion(e.target.value as 'watched' | 'passed')}
          >
            <option value="watched">Watched to the end</option>
            <option value="passed">Watched and passed</option>
          </select>
        </label>
        {completion === 'passed' && (
          <label className="flex flex-col gap-1 text-xs">
            Passing score (%)
            <input
              type="number"
              min={0}
              max={100}
              className="h-9 w-24 rounded-md border border-border bg-background px-2 text-sm"
              value={mastery}
              onChange={(e) => setMastery(e.target.value)}
            />
          </label>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={!published || busy}
          onClick={() => void download()}
        >
          <Download className="mr-1 h-4 w-4" aria-hidden /> Download
        </Button>
      </div>
      {!published && <p className="text-xs text-muted-foreground">Publish first to export.</p>}
      {msg && (
        <p role="status" className="text-xs">
          {msg}
        </p>
      )}
      <p className="text-[11px] text-muted-foreground">
        If the video limits which sites may embed it, add your LMS domain to that list.
      </p>
    </fieldset>
  );
}
