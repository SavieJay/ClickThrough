import { Redis } from 'ioredis';
import { env } from './env';

let client: Redis | undefined;

export function redis(): Redis {
  client ??= new Redis(env().REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: false });
  return client;
}

export async function disconnectRedis(): Promise<void> {
  if (client) {
    await client.quit().catch(() => undefined);
    client = undefined;
  }
}
