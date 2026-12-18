import { z } from 'zod';
import { interactionBaseSchema } from '../interactions';

export const clientId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, 'Invalid id');

export const sceneSchema = z.object({
  id: clientId,
  name: z.string().trim().min(1).max(120),
  startTime: z.number().min(0),
  endTime: z.number().min(0),
  isStart: z.boolean().default(false),
  posX: z.number().default(0),
  posY: z.number().default(0),
});
export type SceneInput = z.infer<typeof sceneSchema>;

export const edgeSchema = z.object({
  id: clientId,
  fromInteractionId: clientId.nullable().optional(),
  fromOptionId: z.string().max(64).nullable().optional(),
  fromSceneId: clientId.nullable().optional(),
  toSceneId: clientId.nullable().optional(),
  toTimecode: z.number().min(0).nullable().optional(),
  label: z.string().max(120).nullable().optional(),
});
export type EdgeInput = z.infer<typeof edgeSchema>;

/** The full editor document, saved atomically with optimistic concurrency. */
export const editorSaveSchema = z.object({
  version: z.number().int().min(1),
  interactions: z.array(interactionBaseSchema.extend({ id: clientId })).max(500),
  scenes: z.array(sceneSchema).max(200).default([]),
  edges: z.array(edgeSchema).max(1000).default([]),
  settings: z.record(z.unknown()).optional(),
  theme: z.record(z.unknown()).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});
export type EditorSave = z.infer<typeof editorSaveSchema>;

export const videoPasswordSchema = z.object({ password: z.string().min(4).max(200).nullable() });
export const applyTemplateSchema = z.object({ templateId: z.string().max(64) });
export const personalizedLinksSchema = z.object({ csv: z.string().min(1).max(5_000_000) });
