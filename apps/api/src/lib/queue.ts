import { Queue, type JobsOptions } from 'bullmq';
import { env } from './env';
import { redis } from './redis';

export const QUEUES = {
  media: 'media',
  events: 'events',
  webhooks: 'webhooks',
  integrations: 'integrations',
  exports: 'exports',
  ai: 'ai',
  deadLetter: 'dead-letter',
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const DEFAULT_JOB_OPTS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

const queues = new Map<string, Queue>();

export function queue(name: QueueName): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, {
      connection: redis(),
      prefix: env().QUEUE_PREFIX,
      defaultJobOptions: DEFAULT_JOB_OPTS,
    });
    queues.set(name, q);
  }
  return q;
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}

export interface MediaJob {
  videoId: string;
}
export async function enqueueMedia(videoId: string): Promise<void> {
  // jobId de-duplicates concurrent requests to process the same video.
  await queue(QUEUES.media).add('process', { videoId } satisfies MediaJob, {
    jobId: `media-${videoId}-${Date.now()}`,
  });
}

export type AiJob =
  { kind: 'index'; videoId: string } | { kind: 'translate'; translationId: string };
export async function enqueueAi(job: AiJob): Promise<void> {
  const id = job.kind === 'index' ? `ai-index-${job.videoId}` : `ai-tr-${job.translationId}`;
  await queue(QUEUES.ai).add(job.kind, job, { jobId: `${id}-${Date.now()}` });
}
