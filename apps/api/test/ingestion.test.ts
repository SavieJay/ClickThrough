import { readFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import supertest from 'supertest';
import type { FastifyInstance } from 'fastify';
import { Client, makeApp, resetDb } from './helpers';
import { sampleVideo } from './fixtures';
import { processVideo } from '../src/jobs/media';
import { prisma } from '../src/lib/db';
import { partSizeFor } from '../src/routes/videos';
import { isPublicAddress, validateUrl } from '../src/lib/safe-fetch';
import { pickRenditions, spritePlan, spriteVtt } from '../src/media/pipeline';
import { parseIsoDuration } from '../src/sources';

let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(resetDb);

const path = (url: string) => new URL(url).pathname + new URL(url).search;

describe('upload → transcode → signed playback', () => {
  it('uploads in parts, processes to HLS, and serves signed media', async () => {
    const owner = await Client.signup(app, 'up@example.com');
    const bytes = readFileSync(sampleVideo());
    const created = await owner
      .post('/v1/videos/uploads', {
        filename: 'Intro Clip.mp4',
        size: bytes.length,
        contentType: 'video/mp4',
      })
      .expect(201);
    expect(created.body.totalParts).toBe(1);
    const { videoId, parts } = created.body as {
      videoId: string;
      parts: { partNumber: number; url: string }[];
    };

    // The browser PUTs straight to the presigned URL (local driver → API endpoint).
    const put = await supertest(app.server)
      .put(path(parts[0]!.url))
      .set('content-type', 'application/octet-stream')
      .send(bytes)
      .expect(200);
    const etag = put.headers.etag as string;

    // Resume info reports the stored part.
    const resume = await owner.get(`/v1/videos/${videoId}/upload`).expect(200);
    expect(resume.body.uploadedParts).toEqual([{ partNumber: 1, etag }]);

    // A wrong etag is rejected.
    await owner
      .post(`/v1/videos/${videoId}/upload/complete`, { parts: [{ partNumber: 1, etag: '"nope"' }] })
      .expect(400);
    const done = await owner
      .post(`/v1/videos/${videoId}/upload/complete`, { parts: [{ partNumber: 1, etag }] })
      .expect(200);
    expect(done.body.status).toBe('processing');
    expect(done.body.title).toBe('Intro Clip');

    await processVideo(videoId);

    const v = (await owner.get(`/v1/videos/${videoId}`).expect(200)).body;
    expect(v.status).toBe('ready');
    expect(v.durationSec).toBeCloseTo(3, 0);
    expect(v.width).toBe(320);
    expect(v.playback.kind).toBe('hls');
    expect(v.captionTracks).toHaveLength(1);
    expect(v.captionTracks[0].lang).toBe('eng');

    const api = supertest(app.server);
    const master = await api.get(path(v.playback.url)).expect(200);
    expect(master.headers['content-type']).toContain('mpegurl');
    expect(master.text).toContain('#EXT-X-STREAM-INF');
    const variant = master.text.split('\n').find((l: string) => l.endsWith('.m3u8'))!;
    const base = path(v.playback.url).replace(/master\.m3u8$/, '');
    const playlist = await api.get(base + variant).expect(200);
    const seg = playlist.text.split('\n').find((l: string) => l.endsWith('.ts'))!;
    const segRes = await api.get(base + variant.replace(/index\.m3u8$/, '') + seg).expect(200);
    expect(segRes.body.length).toBeGreaterThan(1000);
    const partial = await api
      .get(base + variant.replace(/index\.m3u8$/, '') + seg)
      .set('range', 'bytes=0-99')
      .expect(206);
    expect(partial.headers['content-range']).toMatch(/^bytes 0-99\//);

    await api.get(path(v.thumbnailUrl)).expect(200);
    const vtt = await api.get(path(v.spriteUrl)).expect(200);
    expect(vtt.text).toContain('sprite.jpg#xywh=');
    const cap = await api.get(path(v.captionTracks[0].url)).expect(200);
    expect(cap.text).toContain('Hello there');

    // Tampered signature, path traversal and the original file are refused.
    await api
      .get(path(v.playback.url).replace(/\/[0-9a-f]{32}\//, '/' + '0'.repeat(32) + '/'))
      .expect(403);
    await api.get(base.replace(/hls\/$/, '') + 'original.mp4').expect(404);
    await api.get(base + '../../original.mp4').expect(404);
  });

  it('marks unreadable files as failed', async () => {
    const owner = await Client.signup(app, 'bad@example.com');
    const junk = Buffer.from('definitely not a video');
    const created = await owner
      .post('/v1/videos/uploads', {
        filename: 'x.mp4',
        size: junk.length,
        contentType: 'video/mp4',
      })
      .expect(201);
    const put = await supertest(app.server)
      .put(path(created.body.parts[0].url))
      .send(junk)
      .expect(200);
    await owner
      .post(`/v1/videos/${created.body.videoId}/upload/complete`, {
        parts: [{ partNumber: 1, etag: put.headers.etag }],
      })
      .expect(200);
    await expect(processVideo(created.body.videoId)).rejects.toThrow();
    const v = await prisma().video.findUniqueOrThrow({ where: { id: created.body.videoId } });
    expect(v.status).toBe('failed');
    expect(v.statusMessage).toBeTruthy();
  });

  it('validates upload type and size', async () => {
    const owner = await Client.signup(app, 'val@example.com');
    await owner
      .post('/v1/videos/uploads', {
        filename: 'a.exe',
        size: 10,
        contentType: 'application/x-msdownload',
      })
      .expect(400);
    await owner
      .post('/v1/videos/uploads', { filename: 'a.exe', size: 10, contentType: 'video/mp4' })
      .expect(400);
    await owner
      .post('/v1/videos/uploads', {
        filename: 'a.mp4',
        size: 6 * 1024 ** 3,
        contentType: 'video/mp4',
      })
      .expect(413);
  });

  it('rejects forged part upload tokens', async () => {
    await supertest(app.server).put('/v1/uploads/local/abc.def').send(Buffer.from('x')).expect(403);
  });

  it('computes part sizes within S3 limits', () => {
    expect(partSizeFor(1000)).toBe(10 * 1024 * 1024);
    const huge = 200 * 1024 ** 3;
    expect(Math.ceil(huge / partSizeFor(huge))).toBeLessThanOrEqual(10_000);
  });
});

describe('import by URL', () => {
  it('imports YouTube with oEmbed metadata', async () => {
    const owner = await Client.signup(app, 'yt@example.com');
    const fetchMock = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify({ title: 'A talk', width: 480, height: 270 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await owner
        .post('/v1/videos/import', { url: 'https://youtu.be/dQw4w9WgXcQ' })
        .expect(201);
      expect(res.body).toMatchObject({ title: 'A talk', sourceType: 'youtube', status: 'ready' });
      expect(res.body.playback).toEqual({ kind: 'youtube', videoId: 'dQw4w9WgXcQ' });
      expect(String(fetchMock.mock.calls[0]![0])).toContain('youtube.com/oembed');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('imports Vimeo (with duration) and survives metadata failures', async () => {
    const owner = await Client.signup(app, 'vm@example.com');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ title: 'Vimeo', duration: 42 }))),
    );
    const ok = await owner
      .post('/v1/videos/import', { url: 'https://vimeo.com/123456/abcdef' })
      .expect(201);
    expect(ok.body).toMatchObject({
      durationSec: 42,
      playback: { kind: 'vimeo', videoId: '123456', hash: 'abcdef' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 500 })),
    );
    const fallback = await owner
      .post('/v1/videos/import', { url: 'https://fast.wistia.net/embed/iframe/abc123' })
      .expect(201);
    expect(fallback.body).toMatchObject({
      title: 'Imported video',
      playback: { kind: 'wistia', mediaId: 'abc123' },
    });
    vi.unstubAllGlobals();
  });

  it('blocks SSRF targets', async () => {
    const owner = await Client.signup(app, 'ssrf@example.com');
    for (const url of [
      'http://127.0.0.1/video.mp4',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.5/a.mp4',
      'http://[::1]/a.mp4',
      'http://localhost/a.mp4',
      'https://example.com:8443/a.mp4',
      'http://user:pass@example.com/a.mp4',
    ]) {
      const res = await owner.post('/v1/videos/import', { url }).expect(400);
      expect(res.body.error.code).toMatch(/url_not_allowed|bad_request/);
    }
  });

  it('downloads and transcodes a remote file', async () => {
    const owner = await Client.signup(app, 'remote@example.com');
    const v = await prisma().video.create({
      data: {
        workspaceId: owner.workspaceId,
        publicId: 'remote12345',
        title: 'Remote',
        sourceType: 'url',
        sourceUrl: 'https://cdn.example.com/clip.mp4',
        status: 'processing',
      },
    });
    await processVideo(v.id, { download: (_url, file) => copyFile(sampleVideo(), file) });
    const after = await prisma().video.findUniqueOrThrow({ where: { id: v.id } });
    expect(after.status).toBe('ready');
    expect(after.hlsManifestUrl).toBe('hls/master.m3u8');
  });
});

describe('library', () => {
  it('lists, searches, filters, organises and bulk-edits videos', async () => {
    const owner = await Client.signup(app, 'lib@example.com');
    const other = await Client.signup(app, 'other@example.com');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    const ids: string[] = [];
    for (const [i, title] of ['Onboarding 101', 'Sales pitch', 'Onboarding 102'].entries()) {
      const r = await owner
        .post('/v1/videos/import', { url: `https://youtu.be/aaaaaaaaaa${i}`, title })
        .expect(201);
      ids.push(r.body.id);
    }
    await other
      .post('/v1/videos/import', {
        url: 'https://youtu.be/bbbbbbbbbbb',
        title: 'Onboarding secret',
      })
      .expect(201);
    vi.unstubAllGlobals();

    const search = await owner.get('/v1/videos?search=onboarding').expect(200);
    expect(search.body.data.map((v: { title: string }) => v.title).sort()).toEqual([
      'Onboarding 101',
      'Onboarding 102',
    ]);

    const folder = (await owner.post('/v1/folders', { name: 'Training' }).expect(201)).body;
    const tag = (await owner.post('/v1/tags', { name: 'q1', color: '#ff0000' }).expect(201)).body;
    await owner
      .post('/v1/videos/bulk', { action: 'move', ids: [ids[0], ids[2]], folderId: folder.id })
      .expect(200);
    await owner.post('/v1/videos/bulk', { action: 'tag', ids, tagId: tag.id }).expect(200);
    const inFolder = await owner.get(`/v1/videos?folderId=${folder.id}`).expect(200);
    expect(inFolder.body.data).toHaveLength(2);
    const tagged = await owner.get(`/v1/videos?tagId=${tag.id}`).expect(200);
    expect(tagged.body.data).toHaveLength(3);
    expect(tagged.body.data[0].tags[0].name).toBe('q1');

    // Pagination
    const page1 = await owner.get('/v1/videos?limit=2&sort=title_asc').expect(200);
    expect(page1.body.data).toHaveLength(2);
    const page2 = await owner
      .get(`/v1/videos?limit=2&sort=title_asc&cursor=${page1.body.nextCursor}`)
      .expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.nextCursor).toBeNull();

    // Another tenant's ids are ignored by bulk actions and 404 directly.
    const otherVideos = (await other.get('/v1/videos').expect(200)).body.data;
    const bulk = await owner
      .post('/v1/videos/bulk', { action: 'delete', ids: [otherVideos[0].id] })
      .expect(200);
    expect(bulk.body.updated).toBe(0);
    await owner.get(`/v1/videos/${otherVideos[0].id}`).expect(404);
    await owner
      .post('/v1/videos/bulk', {
        action: 'move',
        ids,
        folderId: (await other.post('/v1/folders', { name: 'x' })).body.id,
      })
      .expect(404);

    await owner.post('/v1/videos/bulk', { action: 'delete', ids: [ids[1]] }).expect(200);
    expect((await owner.get('/v1/videos').expect(200)).body.data).toHaveLength(2);
    const folders = (await owner.get('/v1/folders').expect(200)).body;
    expect(folders[0].videoCount).toBe(2);
  });
});

describe('media helpers', () => {
  it('blocks non-public addresses', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.1.1',
      '172.20.0.1',
      '192.168.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '::1',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '0.0.0.0',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
      expect(isPublicAddress(ip), ip).toBe(true);
  });

  it('rejects non-http schemes and ports', async () => {
    await expect(validateUrl('file:///etc/passwd')).rejects.toThrow();
    await expect(validateUrl('gopher://example.com')).rejects.toThrow();
    await expect(validateUrl('http://8.8.8.8:22/')).rejects.toThrow();
    await expect(validateUrl('http://8.8.8.8/')).resolves.toMatchObject({ address: '8.8.8.8' });
  });

  it('plans renditions and sprites', () => {
    expect(pickRenditions(1080).map((r) => r.name)).toEqual(['360p', '540p', '720p', '1080p']);
    expect(pickRenditions(720).map((r) => r.name)).toEqual(['360p', '540p', '720p']);
    expect(pickRenditions(240).map((r) => r.height)).toEqual([240]);
    const plan = spritePlan(634, 1280, 720);
    expect(plan.count).toBeLessThanOrEqual(100);
    expect(spriteVtt(plan, 634).split('-->').length - 1).toBe(plan.count);
    expect(parseIsoDuration('PT1H2M3S')).toBe(3723);
    expect(parseIsoDuration('PT45S')).toBe(45);
  });
});
