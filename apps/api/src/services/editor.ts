import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  parseInteraction,
  parseSettings,
  referencedInteractions,
  themeSchema,
  validateBranches,
  videoSettingsSchema,
  type EditorSave,
  type Interaction,
} from '@clickthrough/shared';
import { badRequest, conflict, notFound } from '../lib/errors';
import { sanitizeCss } from '../lib/css';
import type { TenantDb } from '../lib/tenant';
import { prisma } from '../lib/db';

export function newId(): string {
  return randomBytes(12).toString('base64url');
}

/** Settings fields that are never sent to clients. */
const PRIVATE_SETTINGS = ['passwordHash'];

export function publicSettings(raw: unknown): Record<string, unknown> {
  const s = { ...((raw as Record<string, unknown>) ?? {}) };
  for (const k of PRIVATE_SETTINGS) delete s[k];
  return s;
}

export async function loadEditorDoc(db: TenantDb, videoId: string) {
  const video = await db.video.findFirst({ where: { id: videoId, deletedAt: null } });
  if (!video) throw notFound('Video');
  const [interactions, scenes, edges] = await Promise.all([
    db.interaction.findMany({
      where: { videoId },
      orderBy: [{ startTime: 'asc' }, { order: 'asc' }],
    }),
    db.scene.findMany({ where: { videoId }, orderBy: { startTime: 'asc' } }),
    db.edge.findMany({ where: { videoId } }),
  ]);
  return {
    version: video.version,
    interactions: interactions.map(toInteraction),
    scenes: scenes.map((s) => ({
      id: s.id,
      name: s.name,
      startTime: s.startTime,
      endTime: s.endTime,
      isStart: s.isStart,
      posX: s.posX,
      posY: s.posY,
    })),
    edges: edges.map((e) => ({
      id: e.id,
      fromInteractionId: e.fromInteractionId,
      fromOptionId: e.fromOptionId,
      fromSceneId: e.fromSceneId,
      toSceneId: e.toSceneId,
      toTimecode: e.toTimecode,
      label: e.label,
    })),
    settings: {
      ...parseSettings(video.settings),
      passwordProtected: !!(video.settings as Record<string, unknown>)?.passwordHash,
    },
    theme: themeSchema.parse(video.theme ?? {}),
  };
}

export function toInteraction(i: {
  id: string;
  type: string;
  title: string | null;
  sceneId: string | null;
  startTime: number;
  endTime: number;
  pauseVideo: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  style: Prisma.JsonValue;
  config: Prisma.JsonValue;
  conditions: Prisma.JsonValue;
  order: number;
  zIndex: number;
}): Interaction {
  const raw: Interaction = {
    id: i.id,
    type: i.type as Interaction['type'],
    title: i.title,
    sceneId: i.sceneId,
    startTime: i.startTime,
    endTime: i.endTime,
    pauseVideo: i.pauseVideo,
    x: i.x,
    y: i.y,
    width: i.width,
    height: i.height,
    style: (i.style ?? {}) as Interaction['style'],
    config: (i.config ?? {}) as Interaction['config'],
    conditions: (i.conditions ?? null) as Interaction['conditions'],
    order: i.order,
    zIndex: i.zIndex,
  };
  // Fill in defaults for settings added after the row was saved (e.g. older buttons have no
  // variables or integrations). Rows that no longer validate are returned as stored.
  const parsed = parseInteraction(raw);
  return parsed.success ? parsed.data : raw;
}

/** Validate a full editor document: per-type configs and every cross-reference. */
export function validateDoc(doc: EditorSave, durationSec: number | null) {
  const errors: { path: string; message: string }[] = [];
  const interactions: Interaction[] = [];
  const sceneIds = new Set(doc.scenes.map((s) => s.id));
  const ids = new Set<string>();

  doc.interactions.forEach((raw, i) => {
    const r = parseInteraction(raw);
    if (!r.success) {
      errors.push(
        ...r.issues.map((x) => ({ path: `interactions.${i}.${x.path}`, message: x.message })),
      );
      return;
    }
    if (ids.has(r.data.id)) errors.push({ path: `interactions.${i}.id`, message: 'Duplicate id' });
    ids.add(r.data.id);
    if (r.data.sceneId && !sceneIds.has(r.data.sceneId)) {
      errors.push({ path: `interactions.${i}.sceneId`, message: 'Unknown scene' });
    }
    if (durationSec && r.data.startTime > durationSec + 1) {
      errors.push({ path: `interactions.${i}.startTime`, message: 'Starts after the video ends' });
    }
    interactions.push(r.data);
  });

  // Scene references inside click actions, conditions and rules.
  const checkAction = (a: unknown, path: string) => {
    const act = a as { type?: string; sceneId?: string } | undefined;
    if (act?.type === 'scene' && act.sceneId && !sceneIds.has(act.sceneId))
      errors.push({ path, message: 'Unknown scene' });
  };
  interactions.forEach((it, i) => {
    checkAction((it.config as { action?: unknown }).action, `interactions.${i}.config.action`);
    if (it.conditions) {
      for (const ref of referencedInteractions(it.conditions.when)) {
        if (!ids.has(ref))
          errors.push({
            path: `interactions.${i}.conditions`,
            message: 'Refers to a missing interaction',
          });
      }
      checkAction(it.conditions.then, `interactions.${i}.conditions.then`);
    }
  });
  doc.edges.forEach((e, i) => {
    if (e.fromInteractionId && !ids.has(e.fromInteractionId))
      errors.push({ path: `edges.${i}.fromInteractionId`, message: 'Unknown interaction' });
    if (e.fromSceneId && !sceneIds.has(e.fromSceneId))
      errors.push({ path: `edges.${i}.fromSceneId`, message: 'Unknown scene' });
    if (e.toSceneId && !sceneIds.has(e.toSceneId))
      errors.push({ path: `edges.${i}.toSceneId`, message: 'Unknown scene' });
    if (!e.toSceneId && e.toTimecode == null)
      errors.push({ path: `edges.${i}`, message: 'A path needs a target scene or time' });
  });

  let settings: ReturnType<typeof videoSettingsSchema.parse> | undefined;
  if (doc.settings) {
    const r = videoSettingsSchema.safeParse(doc.settings);
    if (!r.success)
      errors.push(
        ...r.error.issues.map((x) => ({
          path: `settings.${x.path.join('.')}`,
          message: x.message,
        })),
      );
    else {
      settings = r.data;
      settings.rules.forEach((rule, i) => {
        for (const ref of referencedInteractions(rule.when)) {
          if (!ids.has(ref))
            errors.push({
              path: `settings.rules.${i}`,
              message: 'Refers to a missing interaction',
            });
        }
        if (rule.trigger.on === 'interaction' && !ids.has(rule.trigger.interactionId)) {
          errors.push({ path: `settings.rules.${i}.trigger`, message: 'Unknown interaction' });
        }
        checkAction(rule.then, `settings.rules.${i}.then`);
      });
    }
  }
  let theme: ReturnType<typeof themeSchema.parse> | undefined;
  if (doc.theme) {
    const r = themeSchema.safeParse(doc.theme);
    if (!r.success)
      errors.push(
        ...r.error.issues.map((x) => ({ path: `theme.${x.path.join('.')}`, message: x.message })),
      );
    else theme = { ...r.data, customCss: sanitizeCss(r.data.customCss) };
  }
  return { errors, interactions, settings, theme };
}

/**
 * Replace a video's interactions/scenes/edges/settings/theme atomically.
 * Fails with 409 if `doc.version` is stale (someone else saved first).
 */
export async function saveEditorDoc(
  db: TenantDb,
  workspaceId: string,
  videoId: string,
  doc: EditorSave,
) {
  const video = await db.video.findFirst({ where: { id: videoId, deletedAt: null } });
  if (!video) throw notFound('Video');
  const { errors, interactions, settings, theme } = validateDoc(doc, video.durationSec);
  if (errors.length) throw badRequest('The video has invalid interactions', errors);

  // "Switch to another video" must point at a video in this workspace.
  const targets = new Map<string, string>();
  interactions.forEach((it, i) => {
    const a = (it.config as { action?: { type?: string; videoId?: string } }).action;
    if (a?.type === 'switch_video' && a.videoId)
      targets.set(a.videoId, `interactions.${i}.config.action.videoId`);
  });
  if (targets.size) {
    const found = await db.video.findMany({
      where: { id: { in: [...targets.keys()] }, deletedAt: null },
      select: { id: true },
    });
    const ok = new Set(found.map((v) => v.id));
    const missing = [...targets].filter(([vid]) => !ok.has(vid));
    if (missing.length)
      throw badRequest(
        'The video has invalid interactions',
        missing.map(([, path]) => ({ path, message: 'Unknown video' })),
      );
  }

  // Client-generated ids must not collide with rows owned by another video or workspace.
  const raw = prisma();
  const clash = await Promise.all([
    raw.interaction.count({
      where: { id: { in: interactions.map((i) => i.id) }, NOT: { videoId } },
    }),
    raw.scene.count({ where: { id: { in: doc.scenes.map((x) => x.id) }, NOT: { videoId } } }),
    raw.edge.count({ where: { id: { in: doc.edges.map((x) => x.id) }, NOT: { videoId } } }),
  ]);
  if (clash.some((n) => n > 0))
    throw conflict('Some ids are already in use. Generate new ids and retry.');

  const existingSettings = (video.settings ?? {}) as Record<string, unknown>;
  const mergedSettings = settings
    ? { ...settings, passwordHash: existingSettings.passwordHash }
    : undefined;

  return db.$transaction(async (tx) => {
    const bumped = await tx.video.updateMany({
      where: { id: videoId, version: doc.version, workspaceId },
      data: {
        version: { increment: 1 },
        ...(doc.title ? { title: doc.title } : {}),
        ...(mergedSettings ? { settings: mergedSettings as Prisma.InputJsonValue } : {}),
        ...(theme ? { theme: theme as Prisma.InputJsonValue } : {}),
      },
    });
    if (bumped.count === 0) {
      const current = await tx.video.findUnique({
        where: { id: videoId },
        select: { version: true },
      });
      throw conflict('This video was changed elsewhere. Reload to get the latest version.', {
        currentVersion: current?.version,
      });
    }
    // Replace children. Order matters for FKs: edges → interactions → scenes.
    await tx.edge.deleteMany({ where: { videoId, workspaceId } });
    await tx.interaction.deleteMany({
      where: { videoId, workspaceId, id: { notIn: interactions.map((i) => i.id) } },
    });
    await tx.scene.deleteMany({
      where: { videoId, workspaceId, id: { notIn: doc.scenes.map((s) => s.id) } },
    });
    for (const s of doc.scenes) {
      const data = {
        name: s.name,
        startTime: s.startTime,
        endTime: s.endTime,
        isStart: s.isStart,
        posX: s.posX,
        posY: s.posY,
      };
      await tx.scene.upsert({
        where: { id: s.id, workspaceId },
        create: { id: s.id, workspaceId, videoId, ...data },
        update: data,
      });
    }
    for (const [order, it] of interactions.entries()) {
      const data = {
        type: it.type,
        title: it.title ?? null,
        sceneId: it.sceneId ?? null,
        startTime: it.startTime,
        endTime: it.endTime,
        pauseVideo: it.pauseVideo,
        x: it.x,
        y: it.y,
        width: it.width,
        height: it.height,
        style: it.style as Prisma.InputJsonValue,
        config: it.config as Prisma.InputJsonValue,
        conditions: (it.conditions ?? null) as Prisma.InputJsonValue,
        order,
        zIndex: it.zIndex,
      };
      await tx.interaction.upsert({
        where: { id: it.id, workspaceId },
        create: { id: it.id, workspaceId, videoId, ...data },
        update: data,
      });
    }
    if (doc.edges.length) {
      await tx.edge.createMany({
        data: doc.edges.map((e) => ({
          id: e.id,
          workspaceId,
          videoId,
          fromInteractionId: e.fromInteractionId ?? null,
          fromOptionId: e.fromOptionId ?? null,
          fromSceneId: e.fromSceneId ?? null,
          toSceneId: e.toSceneId ?? null,
          toTimecode: e.toTimecode ?? null,
          label: e.label ?? null,
        })),
      });
    }
    return { version: video.version + 1 };
  });
}

/** Branch issues for the document currently stored. */
export function branchIssues(doc: Awaited<ReturnType<typeof loadEditorDoc>>) {
  const byInteraction = Object.fromEntries(doc.interactions.map((i) => [i.id, i.sceneId]));
  // The scene(s) running to the end of the timeline end the video naturally: not dead ends.
  const lastEnd = Math.max(0, ...doc.scenes.map((s) => s.endTime));
  const terminal = doc.scenes.filter((s) => s.endTime >= lastEnd).map((s) => s.id);
  return validateBranches(doc.scenes, doc.edges, byInteraction, terminal);
}

/**
 * Copy interactions/scenes/edges/settings/theme from one video into another with fresh ids.
 * Ids are random tokens, so replacing them throughout the serialized document is safe.
 */
export function remapDoc<T>(doc: T, ids: string[]): T {
  let json = JSON.stringify(doc);
  for (const old of ids) json = json.split(`"${old}"`).join(`"${newId()}"`);
  return JSON.parse(json) as T;
}
