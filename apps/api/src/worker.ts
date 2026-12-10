process.env.SERVICE_NAME ??= 'worker';

const { buildContainer } = await import('./container.js');
const { assertSafeDbRole, createPool, pool } = await import('./db/client.js');
const { env } = await import('./lib/env.js');
const { logger } = await import('./lib/logger.js');
const { INGEST_QUEUE, INGEST_RETRY_LIMIT } = await import('./lib/queue.js');
type IngestJobData = import('./lib/queue.js').IngestJobData;

/**
 * Ingestion worker: parses, chunks, embeds and summarises uploaded versions.
 * Runs as its own process so heavy PDF work never slows down the API.
 */
async function main() {
  await assertSafeDbRole();
  const container = await buildContainer({ role: 'worker' });
  await container.queue.start();

  await container.queue.boss.work<IngestJobData>(
    INGEST_QUEUE,
    { batchSize: 1, localConcurrency: 2 },
    async ([job]) => {
      if (!job) return;
      const finalAttempt = job.retryCount >= INGEST_RETRY_LIMIT;
      await container.ingest.process(job.data, finalAttempt);
    },
  );

  // Re-queue versions stuck in queued/processing (e.g. API crashed between commit and enqueue).
  // Reads ids only, across users, with the owner connection; the job itself runs scoped to the user.
  const sweep = async () => {
    const admin = createPool(env.DATABASE_ADMIN_URL, 1);
    try {
      const { rows } = await admin.query<{ id: string; user_id: string; document_id: string }>(
        `select id, user_id, document_id from document_versions
          where status in ('queued', 'processing') and created_at < now() - interval '5 minutes'`,
      );
      for (const r of rows) {
        await container.queue.enqueue({
          userId: r.user_id,
          documentId: r.document_id,
          versionId: r.id,
        });
      }
      if (rows.length) logger.info({ count: rows.length }, 're-queued stalled versions');
    } catch (err) {
      logger.warn({ err }, 'stalled-version sweep failed');
    } finally {
      await admin.end();
    }
  };
  await sweep();
  const timer = setInterval(() => void sweep(), 5 * 60 * 1000);
  timer.unref();

  logger.info('worker started');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker shutting down');
    clearInterval(timer);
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
