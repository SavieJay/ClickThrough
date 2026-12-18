import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile, copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { hmacSha256, randomToken, safeEqual } from '../lib/crypto';
import type { CompletedPart, ObjectStream, Storage } from './types';

const MIME: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.vtt': 'text/vtt',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
};

/**
 * Filesystem storage for development and tests. Multipart uploads are emulated:
 * presigned part URLs point at the API (`PUT /v1/uploads/local/:token`), which
 * verifies an HMAC token and writes the part to disk.
 */
export class LocalStorage implements Storage {
  readonly driver = 'local' as const;
  constructor(
    private readonly root: string,
    private readonly apiOrigin: string,
    private readonly signingKey: string,
  ) {}

  private file(key: string): string {
    const resolved = path.resolve(this.root, 'objects', key);
    if (!resolved.startsWith(path.resolve(this.root, 'objects') + path.sep))
      throw new Error('Invalid key');
    return resolved;
  }
  private partsDir(uploadId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(uploadId)) throw new Error('Invalid upload id');
    return path.resolve(this.root, 'multipart', uploadId);
  }

  async createMultipartUpload(key: string): Promise<string> {
    const uploadId = randomToken(16);
    await mkdir(this.partsDir(uploadId), { recursive: true });
    await writeFile(path.join(this.partsDir(uploadId), 'key'), key);
    return uploadId;
  }

  async presignPart(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresSec: number,
  ): Promise<string> {
    const payload = Buffer.from(
      JSON.stringify({
        k: key,
        u: uploadId,
        n: partNumber,
        e: Math.floor(Date.now() / 1000) + expiresSec,
      }),
    ).toString('base64url');
    return `${this.apiOrigin}/v1/uploads/local/${payload}.${hmacSha256(this.signingKey, payload)}`;
  }

  /** Verify a part token produced by presignPart. */
  verifyPartToken(token: string): { key: string; uploadId: string; partNumber: number } | null {
    const [payload, sig] = token.split('.');
    if (!payload || !sig || !safeEqual(sig, hmacSha256(this.signingKey, payload))) return null;
    const { k, u, n, e } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      k: string;
      u: string;
      n: number;
      e: number;
    };
    if (e < Date.now() / 1000) return null;
    return { key: k, uploadId: u, partNumber: n };
  }

  async writePart(uploadId: string, partNumber: number, body: Readable): Promise<string> {
    const dir = this.partsDir(uploadId);
    await stat(dir); // throws if the upload doesn't exist
    const target = path.join(dir, String(partNumber).padStart(5, '0'));
    const hash = createHash('md5');
    body.on('data', (chunk: Buffer) => hash.update(chunk));
    await pipeline(body, createWriteStream(target));
    const etag = `"${hash.digest('hex')}"`;
    await writeFile(`${target}.etag`, etag);
    return etag;
  }

  async listParts(_key: string, uploadId: string): Promise<CompletedPart[]> {
    const dir = this.partsDir(uploadId);
    const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.etag')).sort();
    return Promise.all(
      files.map(async (f) => ({
        partNumber: Number(f.slice(0, 5)),
        etag: (await readFile(path.join(dir, f), 'utf8')).trim(),
      })),
    );
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    const dir = this.partsDir(uploadId);
    const stored = new Map(
      (await this.listParts(key, uploadId)).map((p) => [p.partNumber, p.etag]),
    );
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    for (const p of sorted) {
      if (stored.get(p.partNumber) !== p.etag)
        throw new Error(`Part ${p.partNumber} is missing or changed`);
    }
    const target = this.file(key);
    await mkdir(path.dirname(target), { recursive: true });
    const out = createWriteStream(target);
    for (const p of sorted) {
      await pipeline(createReadStream(path.join(dir, String(p.partNumber).padStart(5, '0'))), out, {
        end: false,
      });
    }
    await new Promise<void>((resolve, reject) =>
      out.end((err?: Error | null) => (err ? reject(err) : resolve())),
    );
    await rm(dir, { recursive: true, force: true });
  }

  async abortMultipartUpload(_key: string, uploadId: string): Promise<void> {
    await rm(this.partsDir(uploadId), { recursive: true, force: true });
  }

  async putObject(key: string, body: Buffer | Readable): Promise<void> {
    const target = this.file(key);
    await mkdir(path.dirname(target), { recursive: true });
    if (Buffer.isBuffer(body)) await writeFile(target, body);
    else await pipeline(body, createWriteStream(target));
  }

  async getObject(key: string, range?: string): Promise<ObjectStream | null> {
    const target = this.file(key);
    const st = await stat(target).catch(() => null);
    if (!st?.isFile()) return null;
    const contentType = MIME[path.extname(key).toLowerCase()] ?? 'application/octet-stream';
    const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : st.size - Number(m[2]);
      let end = m[1] && m[2] ? Number(m[2]) : st.size - 1;
      start = Math.max(0, start);
      end = Math.min(end, st.size - 1);
      if (start <= end) {
        return {
          stream: createReadStream(target, { start, end }),
          contentLength: end - start + 1,
          contentType,
          contentRange: `bytes ${start}-${end}/${st.size}`,
          status: 206,
        };
      }
    }
    return { stream: createReadStream(target), contentLength: st.size, contentType, status: 200 };
  }

  async presignGet(): Promise<string | null> {
    return null;
  }

  async downloadToFile(key: string, filePath: string): Promise<void> {
    await copyFile(this.file(key), filePath);
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(this.file(prefix.replace(/\/$/, '')), { recursive: true, force: true });
  }
}
