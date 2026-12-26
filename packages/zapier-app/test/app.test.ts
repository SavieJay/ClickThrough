import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * Runs the app through zapier-platform-core's own tester against a stub of the four
 * ClickThrough endpoints it uses (the real endpoints are covered by the API's tests).
 */
const require = createRequire(import.meta.url);
const calls: { method: string; url: string; auth?: string; body: unknown }[] = [];
const KEY = 'ctk_test_key_123456';
const read = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
const stub = createServer(async (req, res) => {
  const body = await read(req);
  calls.push({
    method: req.method!,
    url: req.url!,
    auth: req.headers.authorization,
    body: body ? JSON.parse(body) : null,
  });
  const send = (status: number, json?: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(json === undefined ? '' : JSON.stringify(json));
  };
  if (req.headers.authorization !== `Bearer ${KEY}`)
    return send(401, { error: { code: 'unauthorized', message: 'Invalid API key' } });
  if (req.url === '/v1/api-key')
    return send(200, {
      id: 'k1',
      name: 'Zapier',
      scopes: ['webhooks:write'],
      workspace: { id: 'w1', name: 'Acme' },
    });
  if (req.method === 'POST' && req.url === '/v1/zapier/hooks') return send(201, { id: 'hook_1' });
  if (req.method === 'DELETE' && req.url === '/v1/zapier/hooks/hook_1') return send(204);
  if (req.method === 'DELETE')
    return send(404, { error: { code: 'not_found', message: 'Webhook not found' } });
  if (req.url === '/v1/zapier/samples/session.completed')
    return send(200, [
      {
        id: 'evt_1',
        event: 'session.completed',
        createdAt: '2026-12-18T00:00:00Z',
        session: { id: 's1' },
      },
    ]);
  send(404, { error: { code: 'not_found', message: 'Not found' } });
});
await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
process.env.CLICKTHROUGH_API_URL = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

const App = require('../index.js');
const zapier = require('zapier-platform-core');
const schema = require('zapier-platform-core/src/tools/schema');
const samples = require('../samples.json');
const appTester = zapier.createAppTester(App);
const auth = { authData: { apiKey: KEY } };

afterAll(() => stub.close());
beforeEach(() => {
  calls.length = 0;
});

describe('Zapier app definition', () => {
  it('passes the Zapier platform schema and has a trigger with a sample per event', () => {
    expect(schema.validateApp(schema.prepareApp(App))).toEqual([]);
    const keys = Object.keys(App.triggers);
    expect(keys).toHaveLength(8);
    for (const t of Object.values(App.triggers) as {
      key: string;
      operation: { sample: { event: string } };
    }[])
      expect(t.operation.sample).toEqual(samples[t.operation.sample.event]);
  });
});

describe('Zapier app runtime', () => {
  it('tests auth with the API key and labels the connection', async () => {
    const res = await appTester(App.authentication.test, auth);
    expect(res.workspace.name).toBe('Acme');
    expect(calls[0]!.auth).toBe(`Bearer ${KEY}`);
    await expect(
      appTester(App.authentication.test, { authData: { apiKey: 'ctk_wrong' } }),
    ).rejects.toThrow(/invalid or was revoked/);
  });

  it('subscribes, flattens deliveries, lists samples and unsubscribes', async () => {
    const op = App.triggers.session_completed.operation;
    const sub = await appTester(op.performSubscribe, {
      ...auth,
      targetUrl: 'https://hooks.zapier.com/hooks/standard/1/abc',
    });
    expect(sub).toEqual({ id: 'hook_1' });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/v1/zapier/hooks',
      body: {
        hookUrl: 'https://hooks.zapier.com/hooks/standard/1/abc',
        event: 'session.completed',
      },
    });

    const rows = await appTester(op.perform, {
      ...auth,
      cleanedRequest: {
        id: 'evt_9',
        type: 'session.completed',
        createdAt: '2026-12-18T00:00:00Z',
        data: { session: { id: 's9' } },
      },
    });
    expect(rows).toEqual([
      {
        id: 'evt_9',
        event: 'session.completed',
        createdAt: '2026-12-18T00:00:00Z',
        session: { id: 's9' },
      },
    ]);

    const list = await appTester(op.performList, auth);
    expect(list[0].event).toBe('session.completed');

    await appTester(op.performUnsubscribe, { ...auth, subscribeData: { id: 'hook_1' } });
    // Already-deleted hooks (e.g. after a 410) unsubscribe cleanly too.
    await appTester(op.performUnsubscribe, { ...auth, subscribeData: { id: 'gone' } });
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([
      '/v1/zapier/hooks/hook_1',
      '/v1/zapier/hooks/gone',
    ]);
  });
});
