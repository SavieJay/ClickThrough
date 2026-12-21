# Event ingestion load test

`scripts/loadtest/events.mjs` simulates concurrent anonymous viewers of one published video.
Each viewer starts a real session, then sends batches shaped like the player's (play, two
heartbeats, the occasional seek, pause and ended at the end) on the player's 5-second flush
cadence, sped up by `--speed`. After the run it waits for the worker to drain the `events`
queue and checks that every accepted event was stored.

```bash
# API and worker in production mode, rate limits off (they are per IP or per session, and the
# test runs from a single machine):
RATE_LIMIT_DISABLED=true NODE_ENV=production node apps/api/dist/server.js
RATE_LIMIT_DISABLED=true NODE_ENV=production node apps/api/dist/worker.js

node scripts/loadtest/events.mjs --api http://localhost:4000 --video <publicId> \
  --viewers 1000 --speed 5 --duration 30 \
  --database-url postgresql://postgres:postgres@localhost:5432/clickthrough
```

## Results (2026-12-21)

One 4-core, 15 GB machine ran the load generator, the API, one worker, Postgres 16 and Redis 7
together, so these are lower bounds for a real deployment. "Real viewers" = viewers × speed.

| Run                                | Batches/s | Batch latency p50 / p95 / p99 | Worker events/s | Backlog after stop | Lost |
| ---------------------------------- | --------: | ----------------------------- | --------------: | -----------------: | ---: |
| 200 × 5 (≈1,000 real), before      |       199 | 4 / 13 / 34 ms                |  434 (all kept) |                0 s |    0 |
| 1,000 × 5 (≈5,000 real), before    |       924 | 31 / 116 / 1,265 ms           |           1,008 |               31 s |    0 |
| 2,000 × 10 (≈20,000 real), before  |     1,649 | 379 / 881 / 955 ms            |             995 |               81 s |    0 |
| 1,000 × 5, after worker changes    |       907 | 31 / 79 / 1,550 ms            |           1,509 |              9.7 s |    0 |
| 1,000 × 5, after, concurrency 20   |       889 | 39 / 134 / 1,735 ms           |           1,650 |              5.5 s |    0 |
| 200 × 1 from one IP, limits **on** |        40 | 5 / 8 / 11 ms                 |   86 (all kept) |                0 s |    0 |

No run lost an accepted event. The API accepts batches faster than one worker can store them,
and the queue absorbs the difference. The p99 tail at 1,000 viewers comes from the burst of
1,000 session starts in the first second competing with the worker for CPU and connections.

## What changed

- **Fewer round trips per batch** (9 → 6): the advisory lock and session read are one query,
  aggregates and the scene path are one query, and completion comes back from the update. The
  recompute-from-stored-events design (D35) is unchanged, so retries and duplicates stay
  harmless. Worker throughput rose about 50%.
- **`EVENTS_CONCURRENCY`** (default 10) sets how many batches a worker stores in parallel. Keep it
  below the Prisma pool size (`?connection_limit=` on `DATABASE_URL`; default 2 × CPUs + 1).
- **Event batches are logged at debug level** in the worker (thousands a second under load).
- **Viewer rate limits are per session, not per IP** (found by this test): the player sends about
  12 batches a minute, so the old 240-a-minute per-IP limit cut off an office or classroom
  behind one NAT address at about 20 viewers, and their events were lost after retries. Now:
  120 event batches a minute per viewer session, 60 answers a minute per session, and 300
  session starts a minute per IP.

## Capacity guidance

One worker process stores about 1,500 events/s on a shared 4-core box. A viewer produces about
0.4 events/s, so that is roughly 3,500 concurrently watching viewers per worker before the queue
starts to grow. Scale by adding worker replicas (they share the queue; batches for one session
are serialized by the advisory lock) and give Postgres its own machine. Watch the BullMQ
`events` queue length: a steadily growing backlog means more workers are needed.
