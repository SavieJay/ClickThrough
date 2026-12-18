import type { PlayerEvent, PlayerEventType } from '@clickthrough/shared/events';

export interface TrackerOptions {
  endpoint: string;
  sessionToken: string;
  /** Flush interval; also the heartbeat cadence. */
  intervalMs?: number;
  maxBatch?: number;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  now?: () => number;
}

const MAX_BUFFER = 1000;

function uid(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Batches player events to POST /v1/events. Events carry client ids so retries are
 * idempotent. Failed batches are retried with backoff and kept in a small offline buffer
 * (localStorage, per session) until they go through; on page hide we use sendBeacon.
 */
export class EventTracker {
  private queue: PlayerEvent[] = [];
  private inflight = false;
  private failures = 0;
  private nextAttempt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly key: string;
  private readonly o: Required<Omit<TrackerOptions, 'storage'>> & {
    storage: TrackerOptions['storage'];
  };

  constructor(opts: TrackerOptions) {
    this.o = {
      intervalMs: 5000,
      maxBatch: 50,
      fetchImpl: (...a) => fetch(...a),
      now: () => Date.now(),
      ...opts,
      storage: opts.storage === undefined ? safeLocalStorage() : opts.storage,
    };
    this.key = `ct_events_${opts.sessionToken.split('.')[0]}`;
    try {
      const saved = this.o.storage?.getItem(this.key);
      if (saved) this.queue = (JSON.parse(saved) as PlayerEvent[]).slice(0, MAX_BUFFER);
    } catch {
      /* corrupt buffer: drop it */
    }
  }

  track(type: PlayerEventType, t?: number, data?: Record<string, unknown>): PlayerEvent {
    const e: PlayerEvent = { id: uid(), type, ts: this.o.now() };
    if (t !== undefined && Number.isFinite(t)) e.t = Math.round(t * 100) / 100;
    if (data) e.data = data;
    this.queue.push(e);
    if (this.queue.length > MAX_BUFFER) this.queue.splice(0, this.queue.length - MAX_BUFFER);
    this.persist();
    if (this.queue.length >= this.o.maxBatch) void this.flush();
    return e;
  }

  get pending(): number {
    return this.queue.length;
  }

  start(onTick?: () => void) {
    this.stop();
    this.timer = setInterval(() => {
      onTick?.();
      void this.flush();
    }, this.o.intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async flush(): Promise<boolean> {
    if (this.inflight || !this.queue.length) return true;
    if (this.o.now() < this.nextAttempt) return false;
    const batch = this.queue.slice(0, this.o.maxBatch);
    this.inflight = true;
    try {
      const res = await this.o.fetchImpl(this.o.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionToken: this.o.sessionToken, events: batch }),
        keepalive: true,
      });
      if (
        res.ok ||
        (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)
      ) {
        // Delivered (or permanently rejected — retrying a 4xx won't help).
        const sent = new Set(batch.map((e) => e.id));
        this.queue = this.queue.filter((e) => !sent.has(e.id));
        this.failures = 0;
        this.nextAttempt = 0;
        this.persist();
        return res.ok;
      }
      throw new Error(`HTTP ${res.status}`);
    } catch {
      this.failures++;
      this.nextAttempt = this.o.now() + Math.min(60_000, 1000 * 2 ** this.failures);
      return false;
    } finally {
      this.inflight = false;
    }
  }

  /** Last-chance delivery when the page is hidden/unloaded. */
  beacon(): boolean {
    if (!this.queue.length || typeof navigator === 'undefined' || !navigator.sendBeacon)
      return false;
    const batch = this.queue.slice(0, this.o.maxBatch);
    // text/plain is CORS-safelisted, so the beacon needs no preflight.
    const ok = navigator.sendBeacon(
      this.o.endpoint,
      new Blob([JSON.stringify({ sessionToken: this.o.sessionToken, events: batch })], {
        type: 'text/plain',
      }),
    );
    // Keep the events buffered: if the beacon did land, a later resend is deduplicated server-side.
    return ok;
  }

  private persist() {
    try {
      if (this.queue.length) this.o.storage?.setItem(this.key, JSON.stringify(this.queue));
      else this.o.storage?.removeItem(this.key);
    } catch {
      /* storage full or blocked */
    }
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
