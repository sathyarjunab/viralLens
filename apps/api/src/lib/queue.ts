import { PgBoss } from 'pg-boss';
import { env } from './env.js';
import { logger } from './logger.js';

export const INGEST_QUEUE = 'ingest-version';
export const INGEST_RETRY_LIMIT = 3;

export interface IngestJobData {
  userId: string;
  documentId: string;
  versionId: string;
}

/** What the API needs from the queue. Tests swap in an in-memory fake. */
export interface IngestQueue {
  enqueue(data: IngestJobData): Promise<void>;
}

/**
 * Durable job queue stored in the same Postgres (pg-boss). Jobs survive restarts, are retried
 * with backoff, and a version is only ever queued once at a time (singletonKey).
 */
export class PgBossQueue implements IngestQueue {
  readonly boss: PgBoss;
  private started: Promise<void> | null = null;

  constructor(connectionString = env.DATABASE_ADMIN_URL) {
    this.boss = new PgBoss({ connectionString, schema: 'pgboss', max: 4 });
    this.boss.on('error', (err) => logger.error({ err }, 'job queue error'));
  }

  start(): Promise<void> {
    this.started ??= (async () => {
      await this.boss.start();
      await this.boss.createQueue(INGEST_QUEUE, {
        retryLimit: INGEST_RETRY_LIMIT,
        retryDelay: 15,
        retryBackoff: true,
        expireInSeconds: 30 * 60,
      });
    })();
    return this.started;
  }

  async enqueue(data: IngestJobData): Promise<void> {
    await this.start();
    await this.boss.send(INGEST_QUEUE, data, { singletonKey: data.versionId });
  }

  async stop(): Promise<void> {
    if (this.started) await this.boss.stop({ graceful: true, timeout: 20_000 });
  }
}
