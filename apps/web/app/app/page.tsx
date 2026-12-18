'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FolderPlus,
  Grid2x2,
  Link2,
  List,
  Search,
  Tag as TagIcon,
  Trash2,
  Upload,
} from 'lucide-react';
import { can } from '@clickthrough/shared';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/session';
import { formatDuration, type Folder, type Page, type Tag, type Video } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { FormError } from '@/components/auth/field';
import { UploadDialog } from '@/components/library/upload-dialog';
import { ImportDialog } from '@/components/library/import-dialog';
import { StatusBadge } from '@/components/library/status-badge';
import { cn } from '@/lib/utils';

const selectClass = 'h-9 rounded-lg border border-border bg-background px-2 text-sm';

export default function VideosPage() {
  const { workspace } = useSession();
  const canWrite = can(workspace.role, 'video:write');
  const [videos, setVideos] = useState<Video[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [search, setSearch] = useState('');
  const [folderId, setFolderId] = useState('');
  const [tagId, setTagId] = useState('');
  const [status, setStatus] = useState('');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<'upload' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (search) p.set('search', search);
    if (folderId) p.set('folderId', folderId);
    if (tagId) p.set('tagId', tagId);
    if (status) p.set('status', status);
    return p;
  }, [search, folderId, tagId, status]);

  const load = useCallback(
    async (cursor?: string) => {
      const p = new URLSearchParams(query);
      if (cursor) p.set('cursor', cursor);
      const page = await api<Page<Video>>(`/v1/videos?${p}`);
      setVideos((prev) => (cursor ? [...prev, ...page.data] : page.data));
      setNextCursor(page.nextCursor);
    },
    [query],
  );
  const loadMeta = useCallback(async () => {
    const [f, t] = await Promise.all([api<Folder[]>('/v1/folders'), api<Tag[]>('/v1/tags')]);
    setFolders(f);
    setTags(t);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 200); // debounce search typing
    return () => clearTimeout(t);
  }, [load, workspace.id]);
  useEffect(() => {
    void loadMeta();
  }, [loadMeta, workspace.id]);

  // Poll while anything is processing.
  const busy = videos.some((v) => v.status === 'processing' || v.status === 'uploading');
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [busy, load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      setSelected(new Set());
      await Promise.all([load(), loadMeta()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    }
  }
  const bulk = (body: Record<string, unknown>) =>
    run(() => api('/v1/videos/bulk', { method: 'POST', body: { ids: [...selected], ...body } }));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Videos</h1>
        {canWrite && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setDialog('import')}>
              <Link2 className="h-4 w-4" aria-hidden /> Import link
            </Button>
            <Button onClick={() => setDialog('upload')}>
              <Upload className="h-4 w-4" aria-hidden /> Upload
            </Button>
          </div>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2" role="search">
        <div className="relative min-w-56 flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground"
            aria-hidden
          />
          <Input
            aria-label="Search videos"
            placeholder="Search videos"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          aria-label="Folder"
          className={selectClass}
          value={folderId}
          onChange={(e) => setFolderId(e.target.value)}
        >
          <option value="">All folders</option>
          <option value="none">No folder</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name} ({f.videoCount})
            </option>
          ))}
        </select>
        <select
          aria-label="Tag"
          className={selectClass}
          value={tagId}
          onChange={(e) => setTagId(e.target.value)}
        >
          <option value="">All tags</option>
          {tags.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Status"
          className={selectClass}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">Any status</option>
          {['ready', 'processing', 'uploading', 'failed'].map((s) => (
            <option key={s} value={s}>
              {s[0]!.toUpperCase() + s.slice(1)}
            </option>
          ))}
        </select>
        {canWrite && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="New folder"
            title="New folder"
            onClick={() => {
              const name = window.prompt('Folder name');
              if (name) void run(() => api('/v1/folders', { method: 'POST', body: { name } }));
            }}
          >
            <FolderPlus className="h-4 w-4" />
          </Button>
        )}
        <div className="flex rounded-lg border border-border" role="group" aria-label="View">
          <Button
            variant="ghost"
            size="icon"
            aria-pressed={view === 'grid'}
            aria-label="Grid view"
            onClick={() => setView('grid')}
          >
            <Grid2x2 className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-pressed={view === 'list'}
            aria-label="List view"
            onClick={() => setView('list')}
          >
            <List className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {selected.size > 0 && canWrite && (
        <div
          className="mt-4 flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm"
          role="region"
          aria-label="Bulk actions"
        >
          <span className="font-medium">{selected.size} selected</span>
          <select
            aria-label="Move selected to folder"
            className={selectClass}
            value=""
            onChange={(e) =>
              void bulk({
                action: 'move',
                folderId: e.target.value === 'none' ? null : e.target.value,
              })
            }
          >
            <option value="" disabled>
              Move to…
            </option>
            <option value="none">No folder</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Tag selected"
            className={selectClass}
            value=""
            onChange={async (e) => {
              let id = e.target.value;
              if (id === '__new') {
                const name = window.prompt('Tag name');
                if (!name) return;
                id = (await api<Tag>('/v1/tags', { method: 'POST', body: { name } })).id;
              }
              void bulk({ action: 'tag', tagId: id });
            }}
          >
            <option value="" disabled>
              Add tag…
            </option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
            <option value="__new">+ New tag</option>
          </select>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (window.confirm(`Delete ${selected.size} video(s)? Reports are kept.`))
                void bulk({ action: 'delete' });
            }}
          >
            <Trash2 className="h-4 w-4" aria-hidden /> Delete
          </Button>
          <Button variant="link" size="sm" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}

      <FormError message={error} />

      {videos.length === 0 ? (
        <div className="mt-16 text-center text-muted-foreground">
          <TagIcon className="mx-auto mb-2 h-6 w-6 opacity-40" aria-hidden />
          No videos yet. Upload a file or import a link to get started.
        </div>
      ) : view === 'grid' ? (
        <ul className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-5">
          {videos.map((v) => (
            <li
              key={v.id}
              className="group relative overflow-hidden rounded-lg border border-border bg-background shadow-sm"
            >
              {canWrite && (
                <input
                  type="checkbox"
                  aria-label={`Select ${v.title}`}
                  checked={selected.has(v.id)}
                  onChange={() => toggle(v.id)}
                  className={cn(
                    'absolute left-2 top-2 z-10 h-4 w-4',
                    selected.size === 0 && 'opacity-0 group-hover:opacity-100 focus:opacity-100',
                  )}
                />
              )}
              <Link
                href={`/app/videos/${v.id}`}
                className="block focus-visible:outline-2 focus-visible:outline-ring"
              >
                <div className="relative aspect-video bg-muted">
                  {v.thumbnailUrl ? (
                    <img
                      src={v.thumbnailUrl}
                      alt=""
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                  ) : null}
                  <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1.5 text-xs text-white">
                    {formatDuration(v.durationSec)}
                  </span>
                </div>
                <div className="p-3">
                  <div className="truncate font-medium">{v.title}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <StatusBadge status={v.status} />
                    {v.tags.map((t) => (
                      <Badge key={t.id}>{t.name}</Badge>
                    ))}
                  </div>
                  {v.status === 'failed' && v.statusMessage && (
                    <p className="mt-1 truncate text-xs text-destructive" title={v.statusMessage}>
                      {v.statusMessage}
                    </p>
                  )}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <table className="mt-6 w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr>
              {canWrite && <th className="w-8" />}
              <th className="py-2 font-medium">Title</th>
              <th className="py-2 font-medium">Status</th>
              <th className="py-2 font-medium">Folder</th>
              <th className="py-2 font-medium">Duration</th>
              <th className="py-2 font-medium">Views</th>
              <th className="py-2 font-medium">Created</th>
            </tr>
          </thead>
          <tbody>
            {videos.map((v) => (
              <tr key={v.id} className="border-t border-border">
                {canWrite && (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${v.title}`}
                      checked={selected.has(v.id)}
                      onChange={() => toggle(v.id)}
                    />
                  </td>
                )}
                <td className="py-2">
                  <Link href={`/app/videos/${v.id}`} className="font-medium hover:underline">
                    {v.title}
                  </Link>
                </td>
                <td>
                  <StatusBadge status={v.status} />
                </td>
                <td>{v.folder?.name ?? '—'}</td>
                <td>{formatDuration(v.durationSec)}</td>
                <td>{v.viewCount ?? 0}</td>
                <td>{new Date(v.createdAt).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {nextCursor && (
        <div className="mt-6 text-center">
          <Button variant="outline" onClick={() => void load(nextCursor)}>
            Load more
          </Button>
        </div>
      )}

      <UploadDialog
        open={dialog === 'upload'}
        onClose={() => setDialog(null)}
        folderId={folderId && folderId !== 'none' ? folderId : null}
        onUploaded={() => void load()}
      />
      <ImportDialog
        open={dialog === 'import'}
        onClose={() => setDialog(null)}
        folderId={folderId && folderId !== 'none' ? folderId : null}
        onImported={() => void load()}
      />
    </div>
  );
}
