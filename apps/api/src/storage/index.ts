import path from 'node:path';
import { env } from '../lib/env';
import { LocalStorage } from './local';
import { S3Storage } from './s3';
import type { Storage } from './types';

export type { Storage, CompletedPart, ObjectStream } from './types';
export { LocalStorage } from './local';

let instance: Storage | undefined;

export function storage(): Storage {
  if (!instance) {
    const e = env();
    instance =
      e.STORAGE_DRIVER === 'local'
        ? new LocalStorage(path.resolve(e.LOCAL_STORAGE_DIR), e.API_ORIGIN, e.MASTER_KEY)
        : new S3Storage({
            endpoint: e.S3_ENDPOINT,
            publicEndpoint: e.S3_PUBLIC_ENDPOINT,
            region: e.S3_REGION,
            bucket: e.S3_BUCKET,
            accessKeyId: e.S3_ACCESS_KEY_ID,
            secretAccessKey: e.S3_SECRET_ACCESS_KEY,
            forcePathStyle: e.S3_FORCE_PATH_STYLE,
          });
  }
  return instance;
}

/** Storage layout: everything for a video lives under videos/{id}/. */
export const videoKeys = {
  prefix: (videoId: string) => `videos/${videoId}/`,
  original: (videoId: string, ext: string) => `videos/${videoId}/original${ext}`,
  file: (videoId: string, rel: string) => `videos/${videoId}/${rel}`,
};
