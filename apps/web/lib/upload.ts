import { api } from './api';

interface Part {
  partNumber: number;
  url: string;
}
interface CreateRes {
  videoId: string;
  partSize: number;
  totalParts: number;
  parts: Part[];
}

const RESUME_KEY = 'ct_uploads';
const CONCURRENCY = 3;
const RETRIES = 4;

function fileKey(f: File) {
  return `${f.name}:${f.size}:${f.lastModified}`;
}
function readResume(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(RESUME_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
function writeResume(map: Record<string, string>) {
  localStorage.setItem(RESUME_KEY, JSON.stringify(map));
}

function putPart(
  url: string,
  blob: Blob,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      const etag = xhr.getResponseHeader('etag');
      if (xhr.status >= 200 && xhr.status < 300 && etag) resolve(etag);
      else reject(new Error(`Part upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Network error'));
    signal.addEventListener('abort', () => xhr.abort());
    xhr.send(blob);
  });
}

/**
 * Upload a file with presigned multipart URLs, 3 parts in parallel, retrying each part
 * with backoff. If the same file was partially uploaded before, already-stored parts are skipped.
 */
export async function uploadVideo(
  file: File,
  opts: { folderId?: string | null; onProgress: (fraction: number) => void; signal: AbortSignal },
): Promise<string> {
  const resume = readResume();
  let videoId = resume[fileKey(file)];
  let partSize: number;
  let totalParts: number;
  let done = new Map<number, string>();
  let urls = new Map<number, string>();

  if (videoId) {
    try {
      const info = await api<{
        partSize: number;
        totalParts: number;
        uploadedParts: { partNumber: number; etag: string }[];
      }>(`/v1/videos/${videoId}/upload`);
      partSize = info.partSize;
      totalParts = info.totalParts;
      done = new Map(info.uploadedParts.map((p) => [p.partNumber, p.etag]));
    } catch {
      videoId = undefined;
    }
  }
  if (!videoId) {
    const created = await api<CreateRes>('/v1/videos/uploads', {
      method: 'POST',
      body: {
        filename: file.name,
        size: file.size,
        contentType: file.type || 'video/mp4',
        folderId: opts.folderId ?? null,
      },
    });
    videoId = created.videoId;
    partSize = created.partSize;
    totalParts = created.totalParts;
    urls = new Map(created.parts.map((p) => [p.partNumber, p.url]));
    writeResume({ ...readResume(), [fileKey(file)]: videoId });
  }
  const id = videoId;

  const loaded = new Map<number, number>();
  for (const n of done.keys()) loaded.set(n, Math.min(partSize!, file.size - (n - 1) * partSize!));
  const report = () => opts.onProgress([...loaded.values()].reduce((a, b) => a + b, 0) / file.size);
  report();

  const pending = Array.from({ length: totalParts! }, (_, i) => i + 1).filter((n) => !done.has(n));
  async function urlFor(n: number): Promise<string> {
    const cached = urls.get(n);
    if (cached) {
      urls.delete(n); // presigned URLs may expire; fetch fresh on retry
      return cached;
    }
    const batch = pending.filter((p) => p >= n && !done.has(p)).slice(0, 20);
    const res = await api<{ parts: Part[] }>(`/v1/videos/${id}/upload/parts`, {
      method: 'POST',
      body: { partNumbers: batch.length ? batch : [n] },
    });
    for (const p of res.parts) urls.set(p.partNumber, p.url);
    const url = urls.get(n)!;
    urls.delete(n);
    return url;
  }

  async function worker() {
    while (pending.length) {
      const n = pending.shift()!;
      const blob = file.slice((n - 1) * partSize!, Math.min(n * partSize!, file.size));
      for (let attempt = 0; ; attempt++) {
        try {
          const etag = await putPart(
            await urlFor(n),
            blob,
            (l) => {
              loaded.set(n, l);
              report();
            },
            opts.signal,
          );
          done.set(n, etag);
          loaded.set(n, blob.size);
          report();
          break;
        } catch (err) {
          if (opts.signal.aborted || attempt >= RETRIES) throw err;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length || 1) }, worker));

  await api(`/v1/videos/${id}/upload/complete`, {
    method: 'POST',
    body: { parts: [...done.entries()].map(([partNumber, etag]) => ({ partNumber, etag })) },
  });
  const map = readResume();
  delete map[fileKey(file)];
  writeResume(map);
  return id;
}
