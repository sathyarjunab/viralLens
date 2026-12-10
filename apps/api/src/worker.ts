process.env.SERVICE_NAME ??= 'worker';

const { buildContainer } = await import('./container.js');
const { assertSafeDbRole, pool } = await import('./db/client.js');
const { logger } = await import('./lib/logger.js');
const { startWorker } = await import('./worker-runtime.js');

/**
 * Ingestion worker process. Runs separately from the API so heavy PDF work never slows down
 * requests; scale it independently.
 */
async function main() {
  await assertSafeDbRole();
  const container = await buildContainer({ role: 'worker' });
  const stopWorker = await startWorker(container);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker shutting down');
    await stopWorker();
    await container.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
