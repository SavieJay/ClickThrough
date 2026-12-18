import { z } from 'zod';
import { ALLOWED_UPLOAD_TYPES, VIDEO_STATUSES } from '../video';

export const createUploadSchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    size: z.number().int().positive(),
    contentType: z.string().max(100),
    title: z.string().trim().min(1).max(200).optional(),
    folderId: z.string().max(64).nullable().optional(),
  })
  .refine((v) => v.contentType in ALLOWED_UPLOAD_TYPES, {
    message: 'Unsupported video type',
    path: ['contentType'],
  })
  .refine(
    (v) => {
      const ext = v.filename.slice(v.filename.lastIndexOf('.')).toLowerCase();
      return ALLOWED_UPLOAD_TYPES[v.contentType]?.includes(ext) ?? false;
    },
    { message: 'File extension does not match the content type', path: ['filename'] },
  );

export const presignPartsSchema = z.object({
  partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(500),
});

export const completeUploadSchema = z.object({
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10_000),
        etag: z.string().min(1).max(200),
      }),
    )
    .min(1)
    .max(10_000),
});

export const importVideoSchema = z.object({
  url: z.string().trim().url().max(2048),
  title: z.string().trim().min(1).max(200).optional(),
  folderId: z.string().max(64).nullable().optional(),
});

export const updateVideoSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).nullable().optional(),
  folderId: z.string().max(64).nullable().optional(),
  durationSec: z
    .number()
    .positive()
    .max(24 * 3600)
    .optional(),
  tagIds: z.array(z.string().max(64)).max(50).optional(),
});

export const listVideosSchema = z.object({
  search: z.string().trim().max(200).optional(),
  folderId: z.string().max(64).optional(),
  tagId: z.string().max(64).optional(),
  status: z.enum(VIDEO_STATUSES).optional(),
  sort: z
    .enum(['created_desc', 'created_asc', 'title_asc', 'updated_desc'])
    .default('created_desc'),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  cursor: z.string().max(64).optional(),
});

export const bulkVideosSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move'),
    ids: z.array(z.string()).min(1).max(200),
    folderId: z.string().nullable(),
  }),
  z.object({
    action: z.literal('tag'),
    ids: z.array(z.string()).min(1).max(200),
    tagId: z.string(),
  }),
  z.object({
    action: z.literal('untag'),
    ids: z.array(z.string()).min(1).max(200),
    tagId: z.string(),
  }),
  z.object({ action: z.literal('delete'), ids: z.array(z.string()).min(1).max(200) }),
]);

export const folderSchema = z.object({
  name: z.string().trim().min(1).max(120),
  parentId: z.string().max(64).nullable().optional(),
});
export const tagSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
});
