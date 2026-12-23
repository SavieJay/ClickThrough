import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

async function load(appHosts: string) {
  vi.resetModules();
  process.env.APP_HOSTS = appHosts;
  process.env.API_INTERNAL_URL = 'http://api.internal';
  return (await import('./proxy')).proxy;
}

const req = (url: string, host: string) =>
  new NextRequest(new URL(url, `https://${host}`), { headers: { host } });

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const id = /videos\/([^/]+)\/embed-policy/.exec(url)?.[1];
      if (id === 'acmeVid1')
        return Response.json({
          frameAncestors: ['https://acme.test'],
          customDomain: 'videos.acme.test',
        });
      return Response.json({ frameAncestors: null, customDomain: null });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.APP_HOSTS;
});

describe('proxy', () => {
  it('answers health probes on any host', async () => {
    const proxy = await load('app.example.test');
    for (const host of ['app.example.test', '127.0.0.1', 'videos.acme.test'])
      expect((await proxy(req('/healthz', host))).status).toBe(200);
    expect((await proxy(req('/login', '127.0.0.1'))).status).toBe(404);
  });

  it('applies each video’s frame-ancestors on the app host', async () => {
    const proxy = await load('app.example.test');
    const res = await proxy(req('/v/acmeVid1', 'app.example.test'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toMatch(
      /frame-ancestors 'self' https:\/\/acme\.test/,
    );
    const dash = await proxy(req('/app/videos', 'app.example.test'));
    expect(dash.status).toBe(200);
    const csp = dash.headers.get('content-security-policy')!;
    expect(csp).toContain("frame-ancestors 'none'");
    // Strict scripts: a fresh nonce per request, no 'unsafe-inline'.
    const script = /script-src ([^;]+)/.exec(csp)![1]!;
    expect(script).toMatch(/^'nonce-[A-Za-z0-9+/=]{24}' 'strict-dynamic'/);
    expect(script).not.toContain('unsafe-inline');
    const again = (await proxy(req('/app/videos', 'app.example.test'))).headers.get(
      'content-security-policy',
    )!;
    expect(again).not.toBe(csp);
  });

  it('serves only the owning workspace’s player pages on a custom domain', async () => {
    const proxy = await load('app.example.test');
    expect((await proxy(req('/v/acmeVid1', 'videos.acme.test'))).status).toBe(200);
    expect((await proxy(req('/embed/acmeVid1', 'videos.acme.test'))).status).toBe(200);
    expect((await proxy(req('/embed.js', 'videos.acme.test'))).status).toBe(200);
    expect((await proxy(req('/v/otherVid', 'videos.acme.test'))).status).toBe(404);
    expect((await proxy(req('/login', 'videos.acme.test'))).status).toBe(404);
    expect((await proxy(req('/app', 'videos.acme.test'))).status).toBe(404);
    expect((await proxy(req('/v/acmeVid1', 'evil.test'))).status).toBe(404);
  });

  it('treats every host as the app when APP_HOSTS is unset (local dev)', async () => {
    const proxy = await load('');
    expect((await proxy(req('/login', 'anything.test'))).status).toBe(200);
  });
});
