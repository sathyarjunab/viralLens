import { createApp } from './app.js';
import { buildContainer } from './container.js';
import { assertSafeDbRole, pool, runMigrations } from './db/client.js';
import { env } from './lib/env.js';
import { logger } from './lib/logger.js';
import { startWorker } from './worker-runtime.js';

async function main() {
  if (env.RUN_MIGRATIONS) await runMigrations();
  await assertSafeDbRole();

  const container = await buildContainer({ role: 'api' });
  // Single-service mode (small deployments, end-to-end tests): also consume ingestion jobs here.
  const stopWorker = env.RUN_WORKER ? await startWorker(container) : null;
  const app = createApp(container.appDeps);
  const server = app.listen(env.API_PORT, () => {
    logger.info({ port: env.API_PORT }, 'api listening');
  });
  // SSE answers can take a while; don't let Node cut long responses.
  server.requestTimeout = 0;
  server.headersTimeout = 65_000;
  server.keepAliveTimeout = 61_000;

  const housekeeping = setInterval(
    () => {
      container.auth
        .purgeExpiredSessions()
        .catch((err) => logger.warn({ err }, 'session purge failed'));
    },
    60 * 60 * 1000,
  );
  housekeeping.unref();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    server.close();
    await stopWorker?.();
    await container.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'api failed to start');
  process.exit(1);
});
