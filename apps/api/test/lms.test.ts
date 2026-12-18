/* eslint-disable @typescript-eslint/no-explicit-any -- parsed XML and xAPI statements are loosely shaped */
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import { LMS_FORMATS, type LmsFormat } from '@clickthrough/shared';
import { Client, makeApp, resetDb } from './helpers';
import { prisma } from '../src/lib/db';
import { env } from '../src/lib/env';
import { lmsPackageFiles, RUNTIME_FILE, type LmsPackageInput } from '../src/services/lms/package';

const WEB = 'https://app.example.test';
const base = (over: Partial<LmsPackageInput> = {}): LmsPackageInput => ({
  format: 'scorm12',
  publicId: 'Pub1234',
  title: 'Safety & "Basics" <101>',
  description: 'Learn the basics',
  webOrigin: WEB,
  completion: 'passed',
  masteryScore: 80,
  ...over,
});
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: false,
});
const arr = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

function xmllint(xml: string, schema?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'lms-'));
  const file = join(dir, 'doc.xml');
  writeFileSync(file, xml);
  const args = ['--noout', ...(schema ? ['--schema', schema] : []), file];
  return execFileSync('xmllint', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// ── Package structure ──────────────────────────────────────────────────────────────────
describe('LMS package contents', () => {
  it.each(LMS_FORMATS)('%s: well-formed XML and a launch page that embeds the player', (format) => {
    const files = lmsPackageFiles(base({ format }));
    for (const [name, body] of Object.entries(files)) if (name.endsWith('.xml')) xmllint(body);
    expect(files['index.html']).toContain(`src="${WEB}/embed/Pub1234"`);
    expect(files['index.html']).toContain(`<script src="${RUNTIME_FILE}">`);
    expect(files['index.html']).toContain('Safety &amp; &quot;Basics&quot; &lt;101&gt;');
    // The bridge must be standalone JavaScript (no TypeScript, no imports).
    expect(() => new vm.Script(files[RUNTIME_FILE]!)).not.toThrow();
    expect(files[RUNTIME_FILE]).not.toMatch(/\bimport\b|\brequire\(/);
  });

  function checkScormResources(manifest: Record<string, any>, files: Record<string, string>) {
    const m = manifest.manifest;
    const org = arr(m.organizations.organization)[0];
    expect(m.organizations['@default']).toBe(org['@identifier']);
    const res = arr(m.resources.resource);
    const ids = new Set(res.map((r) => r['@identifier']));
    for (const item of arr(org.item)) expect(ids.has(item['@identifierref'])).toBe(true);
    for (const r of res) {
      expect(files[r['@href']], `${r['@href']} is in the package`).toBeDefined();
      for (const f of arr(r.file))
        expect(files[f['@href']], `${f['@href']} is in the package`).toBeDefined();
    }
    return { org, res };
  }

  it('SCORM 1.2: ADL metadata, a SCO resource and the mastery score', () => {
    const files = lmsPackageFiles(base({ format: 'scorm12' }));
    const doc = parser.parse(files['imsmanifest.xml']!);
    expect(doc.manifest['@xmlns']).toBe('http://www.imsproject.org/xsd/imscp_rootv1p1p2');
    expect(doc.manifest.metadata).toMatchObject({ schema: 'ADL SCORM', schemaversion: 1.2 });
    const { org, res } = checkScormResources(doc, files);
    expect(res[0]['@adlcp:scormtype']).toBe('sco');
    expect(org.item['adlcp:masteryscore']).toBe(80);
    expect(org.item.title).toBe('Safety & "Basics" <101>');

    const watched = parser.parse(
      lmsPackageFiles(base({ format: 'scorm12', completion: 'watched' }))['imsmanifest.xml']!,
    );
    expect(watched.manifest.organizations.organization.item['adlcp:masteryscore']).toBeUndefined();
  });

  it('SCORM 2004 4th edition: SCO resource and a measure-satisfied objective', () => {
    const files = lmsPackageFiles(base({ format: 'scorm2004' }));
    const doc = parser.parse(files['imsmanifest.xml']!);
    expect(doc.manifest['@xmlns']).toBe('http://www.imsglobal.org/xsd/imscp_v1p1');
    expect(doc.manifest.metadata.schemaversion).toBe('2004 4th Edition');
    const { org, res } = checkScormResources(doc, files);
    expect(res[0]['@adlcp:scormType']).toBe('sco');
    const obj = org.item['imsss:sequencing']['imsss:objectives']['imsss:primaryObjective'];
    expect(obj['@satisfiedByMeasure']).toBe('true');
    expect(obj['imsss:minNormalizedMeasure']).toBe(0.8);
  });

  it('xAPI: tincan.xml declares the activity and launch file', () => {
    const files = lmsPackageFiles(base({ format: 'xapi' }));
    const a = parser.parse(files['tincan.xml']!).tincan.activities.activity;
    expect(a['@id']).toBe(`${WEB}/v/Pub1234`);
    expect(a['@type']).toBe('http://adlnet.gov/expapi/activities/course');
    expect(files[a.launch['#text']]).toBeDefined();
  });

  it('cmi5: course structure validates against the cmi5 schema', () => {
    const xsd = new URL('./fixtures/lms/cmi5-CourseStructure.xsd', import.meta.url).pathname;
    for (const over of [{}, { completion: 'watched' as const }, { masteryScore: 0 }]) {
      const files = lmsPackageFiles(base({ format: 'cmi5', ...over }));
      xmllint(files['cmi5.xml']!, xsd);
      const au = parser.parse(files['cmi5.xml']!).courseStructure.au;
      expect(files[au.url]).toBeDefined();
      if (over.completion === 'watched') expect(au['@moveOn']).toBe('Completed');
      else expect(au['@moveOn']).toBe('CompletedAndPassed');
    }
    // A broken document must fail the schema, proving the check is real.
    const bad = lmsPackageFiles(base({ format: 'cmi5' }))['cmi5.xml']!.replace(
      '<url>index.html</url>',
      '',
    );
    expect(() => xmllint(bad, xsd)).toThrow();
  });
});

// ── Runtime bridge ─────────────────────────────────────────────────────────────────────
type Listener = (e: unknown) => void;
function harness(
  format: LmsFormat,
  opts: {
    search?: string;
    api?: Record<string, unknown>;
    fetch?: unknown;
    over?: Partial<LmsPackageInput>;
  } = {},
) {
  const listeners: Record<string, Listener[]> = {};
  const frame = { contentWindow: {} };
  const parent: Record<string, unknown> = { ...(opts.api ?? {}) };
  parent.parent = parent;
  const top = { location: { href: 'https://lms.example.test/course' } };
  const warnings: string[] = [];
  const win = {
    parent,
    opener: null,
    top,
    location: { search: opts.search ?? '' },
    console: { warn: (m: string) => warnings.push(m) },
    document: { getElementById: (id: string) => (id === 'ct-player' ? frame : null) },
    addEventListener: (t: string, f: Listener) => (listeners[t] ??= []).push(f),
    fetch: opts.fetch,
    crypto: globalThis.crypto,
  };
  const script = lmsPackageFiles(base({ format, ...opts.over }))[RUNTIME_FILE]!;
  // Run the shipped file in its own realm, as the LMS page would.
  vm.runInNewContext(script, { window: win, setTimeout, console: win.console });
  const post = (
    event: string,
    data: object = {},
    from: { origin?: string; source?: unknown } = {},
  ) =>
    (listeners.message ?? []).forEach((f) =>
      f({
        origin: from.origin ?? WEB,
        source: from.source ?? frame.contentWindow,
        data: { source: 'clickthrough', event, data },
      }),
    );
  const fire = (t: string) => (listeners[t] ?? []).forEach((f) => f({}));
  return { post, fire, top, warnings, listeners };
}
const flush = () => new Promise((r) => setTimeout(r, 20));

function scormApi(kind: '12' | '2004', initial: Record<string, string> = {}) {
  const store: Record<string, string> = { ...initial };
  const calls: string[] = [];
  const fn =
    (name: string, impl: (...a: string[]) => string) =>
    (...a: string[]) => {
      calls.push(`${name}(${a.join(',')})`);
      return impl(...a);
    };
  const api =
    kind === '12'
      ? {
          LMSInitialize: fn('LMSInitialize', () => 'true'),
          LMSGetValue: fn('LMSGetValue', (k) => store[k] ?? ''),
          LMSSetValue: fn('LMSSetValue', (k, v) => ((store[k] = v!), 'true')),
          LMSCommit: fn('LMSCommit', () => 'true'),
          LMSFinish: fn('LMSFinish', () => 'true'),
        }
      : {
          Initialize: fn('Initialize', () => 'true'),
          GetValue: fn('GetValue', (k) => store[k] ?? ''),
          SetValue: fn('SetValue', (k, v) => ((store[k] = v!), 'true')),
          Commit: fn('Commit', () => 'true'),
          Terminate: fn('Terminate', () => 'true'),
        };
  return { api, store, calls };
}

describe('LMS runtime: SCORM', () => {
  it('SCORM 1.2 reports incomplete → passed with score, then finishes', () => {
    const s = scormApi('12', { 'cmi.core.lesson_status': 'not attempted' });
    const h = harness('scorm12', { api: { API: s.api } });
    h.post('complete', { score: 50 }); // before ready: ignored
    h.post('ready', { title: 'x' });
    expect(s.store['cmi.core.lesson_status']).toBe('incomplete');
    h.post('complete', { score: 90 }, { origin: 'https://evil.example' }); // wrong origin
    h.post('complete', { score: 90 }, { source: {} }); // not our iframe
    expect(s.store['cmi.core.lesson_status']).toBe('incomplete');
    h.post('complete', { score: 90 });
    h.post('complete', { score: 10 }); // only the first completion counts
    expect(s.store).toMatchObject({
      'cmi.core.lesson_status': 'passed',
      'cmi.core.score.raw': '90',
      'cmi.core.score.max': '100',
    });
    h.fire('pagehide');
    h.fire('beforeunload');
    expect(s.store['cmi.core.session_time']).toMatch(/^\d{4}:\d{2}:\d{2}$/);
    expect(s.store['cmi.core.exit']).toBe('');
    expect(s.calls.filter((c) => c.startsWith('LMSFinish'))).toHaveLength(1);
  });

  it('SCORM 1.2 honours the LMS mastery score and marks failures', () => {
    const s = scormApi('12', { 'cmi.student_data.mastery_score': '95' });
    const h = harness('scorm12', { api: { API: s.api } });
    h.post('ready');
    h.post('complete', { score: 90 });
    expect(s.store['cmi.core.lesson_status']).toBe('failed');
  });

  it('SCORM 1.2 ungraded videos complete on watching; leaving early suspends', () => {
    const s = scormApi('12');
    const h = harness('scorm12', { api: { API: s.api }, over: { completion: 'watched' } });
    h.post('ready');
    h.fire('pagehide');
    expect(s.store['cmi.core.lesson_status']).toBe('incomplete');
    expect(s.store['cmi.core.exit']).toBe('suspend');

    const s2 = scormApi('12');
    const h2 = harness('scorm12', { api: { API: s2.api }, over: { completion: 'watched' } });
    h2.post('ready');
    h2.post('complete', { score: null });
    expect(s2.store['cmi.core.lesson_status']).toBe('completed');
    expect(s2.store['cmi.core.score.raw']).toBeUndefined();
  });

  it('SCORM 2004 sets completion, success and scaled score', () => {
    const s = scormApi('2004', { 'cmi.scaled_passing_score': '0.7' });
    const h = harness('scorm2004', { api: { API_1484_11: s.api } });
    h.post('ready');
    expect(s.store['cmi.completion_status']).toBe('incomplete');
    h.post('complete', { score: 75 });
    expect(s.store).toMatchObject({
      'cmi.completion_status': 'completed',
      'cmi.success_status': 'passed',
      'cmi.score.scaled': '0.75',
      'cmi.score.raw': '75',
    });
    h.fire('pagehide');
    expect(s.store['cmi.exit']).toBe('normal');
    expect(s.store['cmi.session_time']).toMatch(/^PT\d+S$/);
    expect(s.calls.at(-1)).toBe('Terminate()');
  });

  it('plays without tracking when no LMS API is found', () => {
    const h = harness('scorm2004');
    expect(h.warnings.join()).toMatch(/No scorm2004 LMS connection/);
    expect(h.listeners.message).toBeUndefined();
  });
});

interface Req {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}
function lrs(launchData: object = {}) {
  const reqs: Req[] = [];
  const fetch = async (
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ) => {
    reqs.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const json = (o: unknown) => ({ ok: true, status: 200, json: async () => o });
    if (url.startsWith('https://lms.example.test/fetch')) return json({ 'auth-token': 'dG9rZW4=' });
    if (url.includes('activities/state')) return json(launchData);
    return json(['id']);
  };
  const statements = () =>
    reqs
      .filter((r) => r.url.endsWith('/statements'))
      .map((r) => JSON.parse(r.body!) as Record<string, any>);
  return { fetch, reqs, statements };
}
const qs = (o: Record<string, string>) =>
  '?' +
  Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
const ACTOR = {
  objectType: 'Agent',
  name: 'Learner',
  account: { homePage: 'https://lms.example.test', name: 'u1' },
};

describe('LMS runtime: xAPI', () => {
  it('sends initialized, answered, completed, passed and terminated statements', async () => {
    const l = lrs();
    const h = harness('xapi', {
      fetch: l.fetch,
      search: qs({
        endpoint: 'https://lrs.example.test/xapi',
        auth: 'Basic abc',
        actor: JSON.stringify(ACTOR),
        registration: 'reg-1',
      }),
    });
    h.post('ready');
    h.post('answer', { interactionId: 'q1', isCorrect: true, score: 10 });
    h.post('complete', { score: 85 });
    h.fire('pagehide');
    await flush();
    const st = l.statements();
    expect(st.map((s) => s.verb.id.split('/').pop())).toEqual([
      'initialized',
      'answered',
      'completed',
      'passed',
      'terminated',
    ]);
    for (const s of st) {
      expect(s.actor).toEqual(ACTOR);
      expect(s.context.registration).toBe('reg-1');
      expect(s.id).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(st[0]!.object.id).toBe(`${WEB}/v/Pub1234`);
    expect(st[1]!.object.id).toBe(`${WEB}/v/Pub1234/interactions/q1`);
    expect(st[3]!.result).toMatchObject({ success: true, score: { scaled: 0.85 } });
    const req = l.reqs.find((r) => r.url === 'https://lrs.example.test/xapi/statements')!;
    expect(req.headers).toMatchObject({
      Authorization: 'Basic abc',
      'X-Experience-API-Version': '1.0.3',
    });
  });
});

describe('LMS runtime: cmi5', () => {
  const launch = (l: ReturnType<typeof lrs>) =>
    harness('cmi5', {
      fetch: l.fetch,
      search: qs({
        endpoint: 'https://lrs.example.test/xapi/',
        fetch: 'https://lms.example.test/fetch?k=1',
        actor: JSON.stringify(ACTOR),
        registration: 'reg-9',
        activityId: 'https://lms.example.test/au/1',
      }),
    });

  it('fetches the token, reads launch data and sends cmi5-defined statements', async () => {
    const l = lrs({
      launchMode: 'Normal',
      masteryScore: 0.9,
      returnURL: 'https://lms.example.test/return',
      contextTemplate: {
        contextActivities: { grouping: [{ id: 'https://lms.example.test/course' }] },
        extensions: { 'https://w3id.org/xapi/cmi5/context/extensions/sessionid': 's-1' },
      },
    });
    const h = launch(l);
    h.post('ready');
    h.post('answer', { interactionId: 'q1', isCorrect: true, score: 10 }); // not a cmi5 statement
    h.post('complete', { score: 85 });
    h.fire('pagehide');
    await flush();
    expect(l.reqs[0]).toMatchObject({ url: 'https://lms.example.test/fetch?k=1', method: 'POST' });
    expect(l.reqs[1]!.url).toContain('activities/state?stateId=LMS.LaunchData');
    const st = l.statements();
    // LMS mastery (0.9) overrides the package's 80: 85 fails.
    expect(st.map((s) => s.verb.id.split('/').pop())).toEqual([
      'initialized',
      'completed',
      'failed',
      'terminated',
    ]);
    const cats = (s: Record<string, any>) =>
      s.context.contextActivities.category.map((c: { id: string }) => c.id.split('/').pop());
    expect(cats(st[0]!)).toEqual(['cmi5']);
    expect(cats(st[1]!)).toEqual(['cmi5', 'moveon']);
    for (const s of st) {
      expect(s.context.registration).toBe('reg-9');
      expect(s.object.id).toBe('https://lms.example.test/au/1');
      expect(s.context.contextActivities.grouping[0].id).toBe('https://lms.example.test/course');
      expect(s.context.extensions['https://w3id.org/xapi/cmi5/context/extensions/sessionid']).toBe(
        's-1',
      );
    }
    expect(st[2]!.result).toMatchObject({ success: false, score: { scaled: 0.85 } });
    expect(
      l.reqs
        .filter((r) => r.url.endsWith('/statements'))
        .every((r) => r.headers.Authorization === 'Basic dG9rZW4='),
    ).toBe(true);
    expect(h.top.location.href).toBe('https://lms.example.test/return');
  });

  it('sends no completion statements in Browse mode', async () => {
    const l = lrs({ launchMode: 'Browse' });
    const h = launch(l);
    h.post('ready');
    h.post('complete', { score: 100 });
    h.fire('pagehide');
    await flush();
    expect(l.statements().map((s) => s.verb.id.split('/').pop())).toEqual([
      'initialized',
      'terminated',
    ]);
  });
});

// ── Route ──────────────────────────────────────────────────────────────────────────────
let app: FastifyInstance;
beforeAll(async () => {
  ({ app } = await makeApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb();
});

describe('GET /v1/videos/:id/lms-export', () => {
  it('exports published videos as zips, with access checks', async () => {
    const c = await Client.signup(app, 'lms@example.com');
    const v = await prisma().video.create({
      data: {
        workspaceId: c.workspaceId,
        publicId: `lms${Date.now()}`,
        title: 'Fire Safety 101',
        sourceType: 'url',
        sourceUrl: 'https://cdn.example.com/a.m3u8',
        status: 'ready',
        durationSec: 60,
        settings: { passingScore: 70 },
      },
    });
    const url = (q: string) => `/v1/videos/${v.id}/lms-export?${q}`;
    await c.get(url('format=scorm12')).expect(409);
    await prisma().video.update({
      where: { id: v.id },
      data: { published: true, publishedAt: new Date() },
    });
    await c.get(url('format=nope')).expect(400);

    const res = await c
      .get(url('format=scorm2004&completion=passed'))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (d: Buffer) => chunks.push(d));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="fire-safety-101-scorm2004.zip"',
    );
    const files = unzipSync(new Uint8Array(res.body as Buffer));
    expect(Object.keys(files).sort()).toEqual([RUNTIME_FILE, 'imsmanifest.xml', 'index.html']);
    // The video's passing score is the default mastery.
    expect(strFromU8(files['imsmanifest.xml']!)).toContain('<imsss:minNormalizedMeasure>0.7<');
    expect(strFromU8(files['index.html']!)).toContain(`${env().WEB_ORIGIN}/embed/${v.publicId}`);

    await prisma().video.update({ where: { id: v.id }, data: { settings: {} } });
    await c.get(url('format=cmi5&completion=passed')).expect(400);
    await c.get(url('format=cmi5&completion=passed&masteryScore=60')).expect(200);

    const audit = await prisma().auditLog.findFirst({ where: { action: 'video.lms_export' } });
    expect(audit?.meta).toMatchObject({ format: 'scorm2004', masteryScore: 70 });

    const key = (await c.post('/v1/api-keys', { name: 'lms', scopes: ['videos:read'] }).expect(201))
      .body.key;
    await supertest(app.server)
      .get(url('format=xapi'))
      .set('authorization', `Bearer ${key}`)
      .expect(200);
    const other = await Client.signup(app, 'lms2@example.com');
    await other.get(url('format=xapi')).expect(404);
  });
});
