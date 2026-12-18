import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { defaultInteraction, parseCsv } from '@clickthrough/shared';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';
import { sanitizeCss } from '../src/lib/css';
import { verifyViewerLinkToken } from '../src/routes/editor';

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(resetDb);

let seq = 0;
const nid = () => `test_${Date.now().toString(36)}_${++seq}`;

async function readyVideo(c: Client, title = 'Lesson') {
  return prisma().video.create({
    data: {
      workspaceId: c.workspaceId,
      publicId: `p${Date.now()}${++seq}`,
      title,
      sourceType: 'url',
      sourceUrl: 'https://cdn.example.com/a.m3u8',
      status: 'ready',
      durationSec: 120,
      hlsManifestUrl: 'hls/master.m3u8',
      thumbnailUrl: 'thumb.jpg',
      captionTracks: [{ lang: 'en', label: 'English', url: 'captions/en.vtt', kind: 'subtitles' }],
    },
  });
}

describe('editor document', () => {
  it('saves and loads interactions, scenes, edges, settings and theme with versioning', async () => {
    const c = await Client.signup(app, 'ed@example.com');
    const v = await readyVideo(c);
    const doc = (await c.get(`/v1/videos/${v.id}/editor`).expect(200)).body;
    expect(doc).toMatchObject({ version: 1, interactions: [], scenes: [], edges: [] });

    const q = defaultInteraction('question.multiple_choice', 10, nid);
    const sceneA = {
      id: nid(),
      name: 'Intro',
      startTime: 0,
      endTime: 30,
      isStart: true,
      posX: 0,
      posY: 0,
    };
    const sceneB = {
      id: nid(),
      name: 'Next',
      startTime: 30,
      endTime: 60,
      isStart: false,
      posX: 0,
      posY: 0,
    };
    q.sceneId = sceneA.id;
    const optionId = (q.config as { options: { id: string }[] }).options[0]!.id;
    const edges = [
      { id: nid(), fromInteractionId: q.id, fromOptionId: optionId, toSceneId: sceneB.id },
    ];
    const saved = await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 1,
        interactions: [q],
        scenes: [sceneA, sceneB],
        edges,
        settings: { passingScore: 80, chapters: [{ time: 0, title: 'Start' }] },
        theme: {
          primaryColor: '#ff0000',
          customCss:
            '@import url(https://evil.test/x.css); .q { color: red; background: url(javascript:alert(1)) }',
        },
      })
      .expect(200);
    expect(saved.body.version).toBe(2);
    // Scene B runs to the end of the timeline, so it ends the video naturally (no dead end).
    expect(saved.body.branchIssues).toEqual([]);

    const loaded = (await c.get(`/v1/videos/${v.id}/editor`).expect(200)).body;
    expect(loaded.interactions).toHaveLength(1);
    expect(loaded.interactions[0].config.options).toHaveLength(2);
    expect(loaded.edges[0].toSceneId).toBe(sceneB.id);
    expect(loaded.settings.passingScore).toBe(80);
    expect(loaded.settings.endScreen.enabled).toBe(true);
    expect(loaded.theme.customCss).not.toContain('@import');
    expect(loaded.theme.customCss).not.toContain('javascript');
    expect(loaded.theme.customCss).toContain('.ct-player .q');

    // Stale version → 409 with the current version.
    const stale = await c
      .put(`/v1/videos/${v.id}/editor`, { version: 1, interactions: [] })
      .expect(409);
    expect(stale.body.error.details.currentVersion).toBe(2);

    // Removing an interaction deletes it (and its edges).
    await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 2,
        interactions: [],
        scenes: [sceneA, sceneB],
        edges: [],
      })
      .expect(200);
    expect(await prisma().interaction.count({ where: { videoId: v.id } })).toBe(0);
  });

  it('rejects invalid configs and dangling references', async () => {
    const c = await Client.signup(app, 'bad@example.com');
    const v = await readyVideo(c);
    const btn = defaultInteraction('button', 5, nid);
    const bad1 = await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 1,
        interactions: [
          { ...btn, config: { label: 'x', action: { type: 'link', url: 'javascript:alert(1)' } } },
        ],
      })
      .expect(400);
    expect(bad1.body.error.details[0].path).toContain('config.action.url');
    await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 1,
        interactions: [
          { ...btn, config: { label: 'x', action: { type: 'scene', sceneId: 'nonexistent1' } } },
        ],
      })
      .expect(400);
    await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 1,
        interactions: [
          {
            ...btn,
            conditions: {
              when: { fact: 'answer', interactionId: 'missing123', op: 'exists' },
              then: { type: 'show' },
            },
          },
        ],
      })
      .expect(400);
    await c
      .put(`/v1/videos/${v.id}/editor`, { version: 1, interactions: [{ ...btn, id: 'bad id!' }] })
      .expect(400);
  });

  it('cannot write into another workspace’s video', async () => {
    const a = await Client.signup(app, 'a@example.com');
    const b = await Client.signup(app, 'b@example.com');
    const vb = await readyVideo(b);
    await a.get(`/v1/videos/${vb.id}/editor`).expect(404);
    await a.put(`/v1/videos/${vb.id}/editor`, { version: 1, interactions: [] }).expect(404);
    // Reusing an id that exists in another tenant can't hijack the row.
    const it = defaultInteraction('text', 1, nid);
    await b.put(`/v1/videos/${vb.id}/editor`, { version: 1, interactions: [it] }).expect(200);
    const va = await readyVideo(a);
    const res = await a.put(`/v1/videos/${va.id}/editor`, { version: 1, interactions: [it] });
    expect(res.status).toBe(409);
    const row = await prisma().interaction.findUniqueOrThrow({ where: { id: it.id } });
    expect(row.workspaceId).toBe(b.workspaceId);
  });

  it('supports interaction CRUD for API clients', async () => {
    const c = await Client.signup(app, 'crud@example.com');
    const v = await readyVideo(c);
    const { id: _ignored, ...body } = defaultInteraction('button', 3, nid);
    const created = (await c.post(`/v1/videos/${v.id}/interactions`, body).expect(201)).body;
    await c
      .patch(`/v1/videos/${v.id}/interactions/${created.id}`, { startTime: 4, endTime: 9 })
      .expect(200);
    const list = (await c.get(`/v1/videos/${v.id}/interactions`).expect(200)).body;
    expect(list[0]).toMatchObject({ startTime: 4, endTime: 9 });
    await c.delete(`/v1/videos/${v.id}/interactions/${created.id}`).expect(204);
    expect((await c.get(`/v1/videos/${v.id}/interactions`).expect(200)).body).toHaveLength(0);
  });
});

describe('publish, password, duplicate, templates', () => {
  it('publishes only ready videos and hides the password hash', async () => {
    const c = await Client.signup(app, 'pub@example.com');
    const v = await readyVideo(c);
    const pub = await c.post(`/v1/videos/${v.id}/publish`).expect(200);
    expect(pub.body.shareUrl).toMatch(new RegExp(`/v/${v.publicId}$`));
    await c.put(`/v1/videos/${v.id}/password`, { password: 'open sesame' }).expect(200);
    const got = (await c.get(`/v1/videos/${v.id}`).expect(200)).body;
    expect(got.settings.passwordProtected).toBe(true);
    expect(JSON.stringify(got)).not.toContain('scrypt');
    const ed = (await c.get(`/v1/videos/${v.id}/editor`).expect(200)).body;
    expect(JSON.stringify(ed)).not.toContain('scrypt');
    // Saving the editor doc keeps the password.
    await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: ed.version,
        interactions: [],
        settings: ed.settings,
      })
      .expect(200);
    const row = await prisma().video.findUniqueOrThrow({ where: { id: v.id } });
    expect((row.settings as { passwordHash?: string }).passwordHash).toMatch(/^scrypt/);

    const processing = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: 'proc1234567',
        title: 'x',
        sourceType: 'upload',
        status: 'processing',
      },
    });
    await c.post(`/v1/videos/${processing.id}/publish`).expect(409);
  });

  it('blocks publishing with branching errors', async () => {
    const c = await Client.signup(app, 'branch@example.com');
    const v = await readyVideo(c);
    const s = {
      id: nid(),
      name: 'Lonely',
      startTime: 0,
      endTime: 10,
      isStart: false,
      posX: 0,
      posY: 0,
    };
    await c
      .put(`/v1/videos/${v.id}/editor`, { version: 1, interactions: [], scenes: [s] })
      .expect(200);
    const res = await c.post(`/v1/videos/${v.id}/publish`).expect(400);
    expect(res.body.error.details[0].code).toBe('no_start');
  });

  it('duplicates a video with fresh ids and shared media', async () => {
    const c = await Client.signup(app, 'dup@example.com');
    const v = await readyVideo(c, 'Original');
    const q = defaultInteraction('question.true_false', 10, nid);
    const btn = defaultInteraction('button', 20, nid);
    const scene = {
      id: nid(),
      name: 'S',
      startTime: 0,
      endTime: 120,
      isStart: true,
      posX: 0,
      posY: 0,
    };
    btn.config = { label: 'Go', action: { type: 'scene', sceneId: scene.id } } as never;
    await c
      .put(`/v1/videos/${v.id}/editor`, { version: 1, interactions: [q, btn], scenes: [scene] })
      .expect(200);

    const copy = (await c.post(`/v1/videos/${v.id}/duplicate`, {}).expect(201)).body;
    expect(copy.title).toBe('Original (copy)');
    expect(copy.thumbnailUrl).toContain(`/media/${v.id}/`);
    expect(copy.captionTracks[0].url).toContain(`/media/${v.id}/`);
    const doc = (await c.get(`/v1/videos/${copy.id}/editor`).expect(200)).body;
    expect(doc.interactions).toHaveLength(2);
    expect(doc.interactions.map((i: { id: string }) => i.id)).not.toContain(q.id);
    const copiedBtn = doc.interactions.find((i: { type: string }) => i.type === 'button');
    expect(copiedBtn.config.action.sceneId).toBe(doc.scenes[0].id);
    expect(doc.scenes[0].id).not.toBe(scene.id);
  });

  it('saves and applies templates, including built-ins', async () => {
    const c = await Client.signup(app, 'tpl@example.com');
    const v = await readyVideo(c);
    await c
      .put(`/v1/videos/${v.id}/editor`, {
        version: 1,
        interactions: [defaultInteraction('form', 5, nid)],
      })
      .expect(200);
    const tpl = (
      await c
        .post(`/v1/videos/${v.id}/duplicate`, { asTemplate: true, title: 'Lead form' })
        .expect(201)
    ).body;
    const list = (await c.get('/v1/templates').expect(200)).body;
    expect(list.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining(['Knowledge check', 'Lead form']),
    );

    const target = await readyVideo(c, 'Target');
    const applied = (
      await c.post(`/v1/videos/${target.id}/apply-template`, { templateId: tpl.id }).expect(200)
    ).body;
    expect(applied.interactions[0].type).toBe('form');
    const withBuiltin = (
      await c
        .post(`/v1/videos/${target.id}/apply-template`, { templateId: 'builtin:knowledge-check' })
        .expect(200)
    ).body;
    expect(withBuiltin.interactions).toHaveLength(3);
    expect(withBuiltin.settings.passingScore).toBe(70);
  });
});

describe('personalized links', () => {
  it('creates viewers and signed links from CSV', async () => {
    const c = await Client.signup(app, 'csv@example.com');
    const v = await readyVideo(c);
    const csv =
      'Email,Name,Company,Plan\nada@example.com,Ada Lovelace,Engines Ltd,pro\n"grace@example.com","Grace Hopper","Navy, US",=cmd\n';
    const res = await c.post(`/v1/videos/${v.id}/personalized-links`, { csv }).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const rows = parseCsv(res.text);
    expect(rows[0]).toEqual(['Email', 'Name', 'Company', 'Plan', 'link']);
    expect(rows[2]![3]).toBe("'=cmd"); // formula injection neutralised
    const link = new URL(rows[1]![4]!);
    expect(link.pathname).toBe(`/v/${v.publicId}`);
    const viewerId = verifyViewerLinkToken(link.searchParams.get('vt')!);
    const viewer = await prisma().viewer.findUniqueOrThrow({ where: { id: viewerId! } });
    expect(viewer).toMatchObject({
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      attributes: { company: 'Engines Ltd', plan: 'pro' },
    });
    expect(verifyViewerLinkToken(`${viewerId}.forged`)).toBeNull();

    // Re-upload updates rather than duplicating.
    await c
      .post(`/v1/videos/${v.id}/personalized-links`, {
        csv: 'email,plan\nada@example.com,enterprise\n',
      })
      .expect(200);
    const again = await prisma().viewer.findMany({ where: { workspaceId: c.workspaceId } });
    expect(again).toHaveLength(2);
    expect(again.find((x) => x.email === 'ada@example.com')!.attributes).toMatchObject({
      plan: 'enterprise',
      company: 'Engines Ltd',
    });

    await c.post(`/v1/videos/${v.id}/personalized-links`, { csv: 'name\nNobody\n' }).expect(400);
    await c
      .post(`/v1/videos/${v.id}/personalized-links`, { csv: 'email\nnot-an-email\n' })
      .expect(400);
  });
});

describe('css sanitizer', () => {
  it('scopes selectors and strips dangerous constructs', () => {
    const out = sanitizeCss(`
      @import "x.css"; @charset "utf-8";
      body { margin: 0 }
      .btn { color: red; width: expression(alert(1)); behavior: url(x.htc); -moz-binding: url(x) }
      .bg { background: url("https://cdn.example.com/a.png") }
      .bad { background: url(http://insecure/a.png) }
      .esc { content: "\\3c script" }
      @media (max-width: 600px) { .btn { color: blue } }
      @keyframes spin { from { opacity: 0 } to { opacity: 1 } }
    `);
    expect(out).not.toMatch(
      /@import|@charset|expression|behavior|binding|http:\/\/insecure|\\3c|<\/style/,
    );
    expect(out).toContain('.ct-player .btn');
    expect(out).toContain('.ct-player { margin: 0 }');
    expect(out).toContain('https://cdn.example.com/a.png');
    expect(out).toContain('@media (max-width: 600px)');
    expect(out).toMatch(/@keyframes spin \{ from/);
    expect(sanitizeCss('{{{ not css')).toBe('');
    // Markup can't break out of the <style> element: unparseable input yields nothing.
    expect(sanitizeCss('.a{color:red}</style><script>alert(1)</script>')).not.toContain('<');
  });
});
