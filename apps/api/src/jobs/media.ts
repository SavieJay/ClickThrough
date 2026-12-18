import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/db';
import { env } from '../lib/env';
import { safeDownload } from '../lib/safe-fetch';
import { storage, videoKeys } from '../storage';
import { runPipeline } from '../media/pipeline';
import { enqueueAi } from '../lib/queue';

const CONTENT_TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.jpg': 'image/jpeg',
  '.vtt': 'text/vtt',
};

export interface ProcessOptions {
  /** Override the downloader for remote imports (tests). */
  download?: (url: string, file: string, maxBytes: number) => Promise<unknown>;
}

/**
 * Process a video: fetch the original (upload or remote import), transcode to HLS,
 * generate thumbnail/sprite/captions, upload outputs, and mark the video ready.
 * Safe to retry: outputs are overwritten and the DB update is idempotent.
 */
export async function processVideo(videoId: string, opts: ProcessOptions = {}): Promise<void> {
  const db = prisma();
  const video = await db.video.findUnique({ where: { id: videoId } });
  if (!video || video.deletedAt) return;

  const work = await mkdtemp(path.join(os.tmpdir(), 'ct-in-'));
  let outDir: string | undefined;
  try {
    await db.video.update({
      where: { id: videoId },
      data: { status: 'processing', statusMessage: null },
    });
    const input = path.join(work, 'source');
    if (video.sourceType === 'upload') {
      if (!video.sourceRef) throw new Error('Upload has no stored original');
      await storage().downloadToFile(video.sourceRef, input);
    } else if ((video.sourceType === 'url' || video.sourceType === 's3') && video.sourceUrl) {
      await (opts.download ?? safeDownload)(video.sourceUrl, input, env().MAX_IMPORT_BYTES);
    } else {
      throw new Error(`Nothing to process for source type ${video.sourceType}`);
    }

    const out = await runPipeline(input);
    outDir = out.dir;
    const st = storage();
    for (const rel of out.files) {
      await st.putObject(
        videoKeys.file(videoId, rel),
        createReadStream(path.join(out.dir, rel)),
        CONTENT_TYPES[path.extname(rel)] ?? 'application/octet-stream',
      );
    }

    await db.video.update({
      where: { id: videoId },
      data: {
        status: 'ready',
        statusMessage: null,
        durationSec: out.probe.durationSec,
        width: out.probe.width,
        height: out.probe.height,
        hlsManifestUrl: out.manifest,
        thumbnailUrl: out.thumbnail,
        spriteUrl: out.sprite,
        captionTracks: out.captions as unknown as Prisma.InputJsonValue,
      },
    });
    if (out.captions.length) await enqueueAi({ kind: 'index', videoId });
  } catch (err) {
    await db.video.update({
      where: { id: videoId },
      data: { status: 'failed', statusMessage: (err as Error).message.slice(0, 500) },
    });
    throw err;
  } finally {
    await rm(work, { recursive: true, force: true });
    if (outDir) await rm(outDir, { recursive: true, force: true });
  }
}
