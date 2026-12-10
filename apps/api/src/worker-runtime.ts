import type { Container } from './container.js';
import { createPool } from './db/client.js';
import { env } from './lib/env.js';
import { logger } from './lib/logger.js';
import { INGEST_QUEUE, INGEST_RETRY_LIMIT, type IngestJobData } from './lib/queue.js';

/**
 * Starts consuming ingestion jobs: parse, chunk, embed and summarise uploaded versions.
 * Used by the standalone worker process and, with RUN_WORKER=true, inside the API process
 * (single-service deployments and end-to-end tests). Returns a function that stops it.
 */
export async function startWorker(container: Container): Promise<() => Promise<void>> {
  await container.queue.start();

  await container.queue.boss.work<IngestJobData>(
    INGEST_QUEUE,
    { batchSize: 1, localConcurrency: env.WORKER_CONCURRENCY },
    async ([job]) => {
      if (!job) return;
      const finalAttempt = job.retryCount >= INGEST_RETRY_LIMIT;
      await container.ingest.process(job.data, finalAttempt);
    },
  );

  // Re-queue versions stuck in queued/processing (e.g. a crash between commit and enqueue).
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

  logger.info('ingestion worker started');
  return async () => {
    clearInterval(timer);
  };
}
