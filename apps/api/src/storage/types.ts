import type { Readable } from 'node:stream';

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface ObjectStream {
  stream: Readable;
  contentLength?: number;
  contentType?: string;
  contentRange?: string;
  status: 200 | 206;
}

/** Object storage abstraction. Keys are '/'-separated paths without a leading slash. */
export interface Storage {
  readonly driver: 's3' | 'local';
  createMultipartUpload(key: string, contentType: string): Promise<string>;
  presignPart(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresSec: number,
  ): Promise<string>;
  listParts(key: string, uploadId: string): Promise<CompletedPart[]>;
  completeMultipartUpload(key: string, uploadId: string, parts: CompletedPart[]): Promise<void>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
  putObject(key: string, body: Buffer | Readable, contentType: string): Promise<void>;
  getObject(key: string, range?: string): Promise<ObjectStream | null>;
  /** URL a browser can GET directly, if the driver supports it (S3); null for local. */
  presignGet(key: string, expiresSec: number): Promise<string | null>;
  downloadToFile(key: string, filePath: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}
