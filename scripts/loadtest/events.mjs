#!/usr/bin/env node
/**
 * Load test for viewer event ingestion (POST /v1/events).
 *
 * Simulates concurrent anonymous viewers of one published video. Each viewer starts a real
 * session (POST /v1/public/sessions), then sends event batches shaped like the player's
 * (play, heartbeats, an interaction, pause) on the player's flush cadence, sped up by --speed.
 * After the run it waits for the worker to drain the events queue and checks that every
 * accepted event was stored.
 *
 *   node scripts/loadtest/events.mjs --video <publicId> [--api http://localhost:4000]
 *        [--viewers 200] [--duration 30] [--speed 5] [--database-url postgresql://...]
 *
 * --speed 5 sends a batch every second per viewer instead of every 5 s, so 200 viewers load the
 * API like about 1,000 real concurrent viewers. Rate limits are per IP: run the API with
 * RATE_LIMIT_DISABLED=true, or every batch past the 240th a minute is rejected with 429.
 * --database-url enables the stored-event check (needs psql on PATH).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({
  options: {
    api: { type: 'string', default: 'http://localhost:4000' },
    video: { type: 'string' },
    viewers: { type: 'string', default: '200' },
    duration: { type: 'string', default: '30' },
    speed: { type: 'string', default: '5' },
    'database-url': { type: 'string' },
    'drain-timeout': { type: 'string', default: '180' },
  },
});
if (!o.video) {
  console.error('Usage: events.mjs --video <publicId> [--viewers N] [--duration s] [--speed x]');
  process.exit(2);
}
const VIEWERS = Number(o.viewers);
const DURATION_MS = Number(o.duration) * 1000;
const INTERVAL_MS = 5000 / Number(o.speed);
const API = o.api.replace(/\/$/, '');

const lat = { start: [], events: [] };
const status = new Map();
let accepted = 0;
const sessions = [];

async function post(path, body, bucket) {
  const t0 = performance.now();
  let code = 0;
  try {
    const r = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'clickthrough-loadtest' },
      body: JSON.stringify(body),
    });
    code = r.status;
    const json = r.ok ? await r.json() : (await r.text(), null);
    return { code, json };
  } catch {
    return { code, json: null };
  } finally {
    lat[bucket].push(performance.now() - t0);
    const k = `${bucket} ${code || 'network error'}`;
    status.set(k, (status.get(k) ?? 0) + 1);
  }
}

const ev = (type, t, data) => ({
  id: randomUUID().replace(/-/g, '').slice(0, 24),
  type,
  ts: Date.now(),
  t,
  ...(data ? { data } : {}),
});

async function viewer(i, stopAt) {
  // Stagger arrivals over the first interval so batches don't all land on the same tick.
  await new Promise((r) => setTimeout(r, Math.random() * INTERVAL_MS));
  const s = await post(
    '/v1/public/sessions',
    { publicId: o.video, params: {}, referrer: 'https://loadtest.example/' },
    'start',
  );
  if (!s.json?.sessionToken) return;
  const session = { id: s.json.sessionId, sent: 0 };
  sessions.push(session);
  let t = 0;
  let first = true;
  while (Date.now() < stopAt) {
    const batch = first
      ? [ev('view.started', 0), ev('play', 0)]
      : [ev('heartbeat', t, { watched: 5 }), ev('heartbeat', t + 2.5, { watched: 2.5 })];
    if (!first && Math.random() < 0.2) batch.push(ev('seek', t, { from: t, to: t + 3 }));
    first = false;
    t += 5;
    const r = await post(
      '/v1/events',
      { sessionToken: s.json.sessionToken, events: batch },
      'events',
    );
    if (r.code === 202) {
      session.sent += batch.length;
      accepted += batch.length;
    }
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
  const r = await post(
    '/v1/events',
    { sessionToken: s.json.sessionToken, events: [ev('pause', t), ev('ended', t)] },
    'events',
  );
  if (r.code === 202) {
    session.sent += 2;
    accepted += 2;
  }
}

const pct = (a, p) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const fmt = (a) =>
  `n=${a.length} p50=${pct(a, 50).toFixed(1)}ms p95=${pct(a, 95).toFixed(1)}ms ` +
  `p99=${pct(a, 99).toFixed(1)}ms max=${Math.max(...a).toFixed(1)}ms`;

console.log(
  `${VIEWERS} viewers for ${o.duration}s, one batch every ${INTERVAL_MS}ms each ` +
    `(about ${Math.round(VIEWERS * Number(o.speed))} real viewers at the player's 5 s cadence)`,
);
const started = Date.now();
const stopAt = started + DURATION_MS;
await Promise.all(Array.from({ length: VIEWERS }, (_, i) => viewer(i, stopAt)));
const elapsed = (Date.now() - started) / 1000;

console.log(`\nAPI (${elapsed.toFixed(1)}s)`);
console.log(`  sessions started   ${sessions.length}/${VIEWERS}`);
console.log(`  session start      ${fmt(lat.start)}`);
console.log(`  event batches      ${fmt(lat.events)}`);
console.log(
  `  throughput         ${(lat.events.length / elapsed).toFixed(0)} batches/s, ` +
    `${(accepted / elapsed).toFixed(0)} events/s accepted`,
);
console.log(`  responses          ${[...status].map(([k, v]) => `${k}: ${v}`).join(', ')}`);

if (o['database-url'] && sessions.length) {
  const ids = sessions.map((s) => `'${s.id}'`).join(',');
  const stored = () =>
    Number(
      execFileSync(
        'psql',
        [o['database-url'], '-tAc', `SELECT count(*) FROM "Event" WHERE "sessionId" IN (${ids})`],
        { encoding: 'utf8', maxBuffer: 1 << 24 },
      ).trim(),
    );
  const t0 = Date.now();
  let n = stored();
  while (n < accepted && Date.now() - t0 < Number(o['drain-timeout']) * 1000) {
    await new Promise((r) => setTimeout(r, 1000));
    n = stored();
  }
  const drain = (Date.now() - t0) / 1000;
  console.log('\nWorker');
  console.log(`  stored events      ${n}/${accepted}${n === accepted ? '' : '  (MISSING)'}`);
  console.log(`  queue drained      ${drain.toFixed(1)}s after the last request`);
  console.log(`  ingest rate        ${(n / (elapsed + drain)).toFixed(0)} events/s end to end`);
  process.exitCode = n === accepted ? 0 : 1;
}
