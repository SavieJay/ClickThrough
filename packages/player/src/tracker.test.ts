import { describe, expect, it, vi } from 'vitest';
import { EventTracker } from './tracker';

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

describe('EventTracker', () => {
  it('batches events and clears them after delivery', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ accepted: 2 }), { status: 202 }),
    );
    const store = memStore();
    const tr = new EventTracker({
      endpoint: '/v1/events',
      sessionToken: 's1.sig',
      fetchImpl,
      storage: store,
    });
    tr.track('play', 1.234);
    tr.track('heartbeat', 6, { watched: 5 });
    expect(tr.pending).toBe(2);
    expect(store.m.size).toBe(1);
    expect(await tr.flush()).toBe(true);
    expect(tr.pending).toBe(0);
    expect(store.m.size).toBe(0);
    const body = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.sessionToken).toBe('s1.sig');
    expect(body.events.map((e: { type: string }) => e.type)).toEqual(['play', 'heartbeat']);
    expect(body.events[0].t).toBe(1.23);
    expect(new Set(body.events.map((e: { id: string }) => e.id)).size).toBe(2);
  });

  it('keeps events buffered offline and retries with backoff, resending the same ids', async () => {
    let now = 1_000_000;
    let online = false;
    const sent: string[][] = [];
    const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => {
      if (!online) throw new TypeError('Failed to fetch');
      sent.push(JSON.parse(init.body as string).events.map((e: { id: string }) => e.id));
      return new Response('{}', { status: 202 });
    });
    const store = memStore();
    const tr = new EventTracker({
      endpoint: '/e',
      sessionToken: 's2.sig',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      storage: store,
      now: () => now,
    });
    const e = tr.track('pause', 3);
    expect(await tr.flush()).toBe(false);
    expect(await tr.flush()).toBe(false); // still in backoff: no request
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // A reload restores the buffer from storage.
    const restored = new EventTracker({
      endpoint: '/e',
      sessionToken: 's2.sig',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      storage: store,
      now: () => now,
    });
    expect(restored.pending).toBe(1);
    online = true;
    now += 5000;
    expect(await tr.flush()).toBe(true);
    expect(sent).toEqual([[e.id]]);
  });

  it('drops batches the server rejects permanently and retries server errors', async () => {
    const statuses = [500, 400];
    const fetchImpl = vi.fn(async () => new Response('{}', { status: statuses.shift() }));
    let now = 0;
    const tr = new EventTracker({
      endpoint: '/e',
      sessionToken: 's3.sig',
      fetchImpl,
      storage: null,
      now: () => now,
    });
    tr.track('seek', 1);
    await tr.flush();
    expect(tr.pending).toBe(1);
    now += 10_000;
    await tr.flush();
    expect(tr.pending).toBe(0);
  });

  it('uses sendBeacon with a CORS-safe content type on page hide', () => {
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
    const tr = new EventTracker({
      endpoint: 'https://api.test/v1/events',
      sessionToken: 's4.sig',
      storage: null,
    });
    tr.track('pause', 2);
    expect(tr.beacon()).toBe(true);
    const [url, blob] = beacon.mock.calls[0] as unknown as [string, Blob];
    expect(url).toBe('https://api.test/v1/events');
    expect(blob.type).toBe('text/plain');
  });
});
