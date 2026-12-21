import { createServer } from 'node:http';
import { Worker, type Job } from 'bullmq';
import pino from 'pino';
import { env } from './lib/env';
import { redis, disconnectRedis } from './lib/redis';
import { disconnectDb } from './lib/db';
import { QUEUES, queue, closeQueues, type AiJob, type MediaJob } from './lib/queue';
import { indexTranscript, runTranslation } from './ai/genie';
import { processVideo } from './jobs/media';
import { ingestBatch, type EventBatchJob } from './services/ingest';
import { enqueueDueExports, runSchedule } from './services/exports';
import { applyRetention } from './services/privacy';
import { createMailer } from './services/mailer';
import { deliver, requeueOverdueDeliveries } from './services/webhooks';
import { reportUsage, sendTrialEmails } from './services/billing';
import { processIntegrationJob, type IntegrationJob } from './services/integrations';
import { purgeIdempotencyKeys } from './plugins/idempotency';

const log = pino({ level: env().LOG_LEVEL, name: 'worker' });
// Console in development; SMTP when MAIL_DRIVER=smtp.
const mailer = createMailer();

type Processor = (job: Job) => Promise<unknown>;

/** Registered job handlers per queue. Later phases add events, webhooks, exports, ai. */
export const processors: Partial<Record<string, Processor>> = {
  [QUEUES.media]: (job) => processVideo((job.data as MediaJob).videoId),
  [QUEUES.ai]: (job) => {
    const data = job.data as AiJob;
    return data.kind === 'index'
      ? indexTranscript(data.videoId)
      : runTranslation(data.translationId);
  },
  [QUEUES.events]: (job) => ingestBatch(job.data as EventBatchJob),
  [QUEUES.webhooks]: (job) => deliver((job.data as { deliveryId: string }).deliveryId),
  [QUEUES.integrations]: (job) =>
    processIntegrationJob(job.data as IntegrationJob, job.attemptsMade + 1, job.opts.attempts ?? 1),
  [QUEUES.exports]: (job) => {
    switch (job.name) {
      case 'tick':
        return Promise.all([enqueueDueExports(), requeueOverdueDeliveries()]);
      case 'schedule':
        return runSchedule((job.data as { scheduleId: string }).scheduleId, mailer);
      case 'retention':
        return Promise.all([applyRetention(), purgeIdempotencyKeys()]);
      case 'billing':
        return Promise.all([reportUsage(), sendTrialEmails(mailer)]);
      default:
        throw new Error(`unknown exports job ${job.name}`);
    }
  },
};

/** Repeatable jobs: export sweep every 5 minutes, billing hourly, retention once a day. */
async function registerSchedules() {
  const q = queue(QUEUES.exports);
  await q.upsertJobScheduler('exports-tick', { every: 5 * 60_000 }, { name: 'tick' });
  await q.upsertJobScheduler('retention-daily', { pattern: '15 3 * * *' }, { name: 'retention' });
  // Usage metering and trial emails only make sense with billing on.
  if (env().BILLING_ENABLED)
    await q.upsertJobScheduler('billing-hourly', { pattern: '7 * * * *' }, { name: 'billing' });
  else await q.removeJobScheduler('billing-hourly');
}

function start() {
  const e = env();
  const workers = Object.entries(processors).map(([name, fn]) => {
    const w = new Worker(name, fn!, {
      connection: redis(),
      prefix: e.QUEUE_PREFIX,
      concurrency: name === QUEUES.media ? 1 : name === QUEUES.events ? e.EVENTS_CONCURRENCY : 10,
    });
    // Event batches complete thousands of times a second under load: log them at debug.
    const level = name === QUEUES.events ? 'debug' : 'info';
    w.on('completed', (job) => log[level]({ queue: name, jobId: job.id }, 'job completed'));
    w.on('failed', async (job, err) => {
      log.error({ queue: name, jobId: job?.id, err: err.message }, 'job failed');
      // After the final attempt, park the job in the dead-letter queue for inspection/replay.
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
        await queue(QUEUES.deadLetter).add('dead', {
          queue: name,
          name: job.name,
          data: job.data,
          error: err.message,
        });
      }
    });
    return w;
  });
  log.info({ queues: Object.keys(processors) }, 'worker started');
  registerSchedules().catch((err: Error) =>
    log.error({ err: err.message }, 'scheduler setup failed'),
  );

  // Liveness/readiness endpoint for orchestrators.
  const health = createServer((req, res) => {
    const ok = workers.every((w) => w.isRunning());
    res.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: ok ? 'ok' : 'down', queues: Object.keys(processors) }));
  }).listen(e.WORKER_HEALTH_PORT);

  const shutdown = async () => {
    log.info('worker shutting down');
    health.close();
    await Promise.all(workers.map((w) => w.close())); // waits for active jobs
    await closeQueues();
    await Promise.all([disconnectDb(), disconnectRedis()]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

if (process.argv[1] && /worker\.(ts|js)$/.test(process.argv[1])) start();
