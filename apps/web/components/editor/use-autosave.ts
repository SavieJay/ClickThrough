'use client';

import { useEffect, useRef } from 'react';
import { api, ApiError } from '@/lib/api';
import type { BranchIssue } from '@clickthrough/shared';
import { useEditor } from './store';

const DEBOUNCE_MS = 1200;

/**
 * Saves the whole document after edits settle. The server rejects stale versions
 * (409), in which case we stop autosaving and ask the user to reload.
 */
export function useAutosave() {
  const doc = useEditor((s) => s.doc);
  const save = useEditor((s) => s.save);
  const inFlight = useRef(false);

  useEffect(() => {
    if (save !== 'dirty') return;
    const t = setTimeout(() => void flush(), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [doc, save]);

  async function flush(): Promise<void> {
    // Wait for an in-flight save, then save whatever is still pending.
    while (inFlight.current) await new Promise((r) => setTimeout(r, 100));
    const s = useEditor.getState();
    if (s.save !== 'dirty') return;
    inFlight.current = true;
    const sent = s.doc;
    s.markSaving();
    try {
      const res = await api<{ version: number; branchIssues: BranchIssue[] }>(
        `/v1/videos/${s.videoId}/editor`,
        {
          method: 'PUT',
          body: {
            version: s.version,
            title: sent.title,
            interactions: sent.interactions,
            scenes: sent.scenes,
            edges: sent.edges,
            settings: sent.settings,
            theme: sent.theme,
          },
        },
      );
      useEditor.getState().markSaved(res.version, res.branchIssues);
      // Edits made while saving leave the store dirty; save again.
      if (useEditor.getState().doc !== sent) useEditor.setState({ save: 'dirty' });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        useEditor
          .getState()
          .markError('Someone else changed this video. Reload to continue.', true);
      } else if (err instanceof ApiError && err.status === 400) {
        const details = (err.details as { path: string; message: string }[] | undefined) ?? [];
        useEditor
          .getState()
          .markError(details.length ? `${details[0]!.path}: ${details[0]!.message}` : err.message);
      } else {
        useEditor.getState().markError('Could not save. Retrying…');
        setTimeout(() => useEditor.setState({ save: 'dirty' }), 5000);
      }
    } finally {
      inFlight.current = false;
    }
  }

  // Save on tab close if possible.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      const st = useEditor.getState().save;
      if (st === 'dirty' || st === 'saving') e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  return { flush };
}
