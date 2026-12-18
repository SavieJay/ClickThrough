import { buildApp } from './app';
import { env } from './lib/env';
import { disconnectDb } from './lib/db';
import { disconnectRedis } from './lib/redis';
import { ensurePlans } from './services/workspaces';

async function main() {
  const e = env();
  const app = await buildApp();
  await ensurePlans();
  await app.listen({ port: e.PORT, host: e.HOST });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    const timer = setTimeout(() => process.exit(1), 15_000).unref();
    try {
      await app.close(); // stops accepting connections, drains in-flight requests
      await Promise.all([disconnectDb(), disconnectRedis()]);
      clearTimeout(timer);
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
