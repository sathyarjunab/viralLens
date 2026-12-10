import { and, eq, ne, sql, sum } from 'drizzle-orm';
import type { DocumentOverviewDto, IngestProgress } from '@docchat/shared';
import type { Ai } from '../ai/openai.js';
import type { UsageTracker } from '../ai/usage.js';
import { db as defaultDb, withUser, type Db } from '../db/client.js';
import { chunks as chunksTable, documents, documentVersions } from '../db/schema.js';
import { env } from '../lib/env.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { IngestJobData } from '../lib/queue.js';
import type { Storage } from '../lib/storage.js';
import { chunkBlocks, type Chunk } from './chunker.js';
import { generateOverview } from './overview.js';
import { MIME_BY_KIND, parseFile, type FileKind } from './parse.js';
import { UnreadableDocumentError } from './types.js';

const KIND_BY_MIME = Object.fromEntries(
  Object.entries(MIME_BY_KIND).map(([k, v]) => [v, k]),
) as Record<string, FileKind>;

/** A failure the user can act on: shown as-is and never retried. */
class PermanentIngestError extends Error {}

/** Text sent to the embedding model: chunk plus where it sits, so the vector carries its context. */
export function embeddingInput(
  title: string,
  chunk: Pick<Chunk, 'headingPath' | 'content'>,
): string {
  return [
    `Document: ${title}`,
    chunk.headingPath ? `Section: ${chunk.headingPath}` : '',
    '',
    chunk.content,
  ]
    .filter((l, i) => l || i === 2)
    .join('\n');
}

export class IngestService {
  constructor(
    private readonly storage: Storage,
    private readonly ai: Ai,
    private readonly usage: UsageTracker,
    private readonly db: Db = defaultDb,
  ) {}

  private async setProgress(userId: string, versionId: string, progress: IngestProgress) {
    await withUser(
      userId,
      (tx) =>
        tx
          .update(documentVersions)
          .set({ progress, status: 'processing' })
          .where(and(eq(documentVersions.id, versionId), ne(documentVersions.status, 'ready'))),
      this.db,
    );
  }

  private async fail(userId: string, versionId: string, message: string) {
    await withUser(
      userId,
      (tx) =>
        tx
          .update(documentVersions)
          .set({ status: 'failed', error: message, progress: null })
          .where(eq(documentVersions.id, versionId)),
      this.db,
    );
  }

  /**
   * Processes one uploaded version. Idempotent: safe to re-run after a crash or retry.
   * `finalAttempt` decides whether a transient error marks the version failed or is retried.
   */
  async process(job: IngestJobData, finalAttempt = true): Promise<void> {
    const { userId, versionId } = job;
    const loaded = await withUser(
      userId,
      async (tx) => {
        const version = await tx.query.documentVersions.findFirst({
          where: eq(documentVersions.id, versionId),
        });
        const doc = version
          ? await tx.query.documents.findFirst({ where: eq(documents.id, version.documentId) })
          : undefined;
        return version && doc ? { version, doc } : null;
      },
      this.db,
    );
    if (!loaded) {
      logger.info({ versionId }, 'version no longer exists; skipping');
      return;
    }
    const { version, doc } = loaded;
    if (version.status === 'ready') return;

    const started = Date.now();
    try {
      await this.usage.assertWithinBudget().catch(() => {
        throw new PermanentIngestError(
          'The daily AI usage limit was reached. Retry this upload tomorrow.',
        );
      });
      await this.setProgress(userId, versionId, { stage: 'parsing' });

      const buffer = await this.storage.get(version.storageKey);
      const kind = KIND_BY_MIME[version.mimeType];
      if (!kind) throw new PermanentIngestError('Unsupported file type.');

      let lastProgressAt = 0;
      const parsed = await parseFile(kind, buffer, {
        transcriber: { transcribe: (png, mode) => this.ai.transcribePage(png, mode, userId) },
        visionPageBudget: env.VISION_PAGES_PER_DOCUMENT,
        onProgress: async (stage, current, total) => {
          if (Date.now() - lastProgressAt < 1000 && current !== total) return;
          lastProgressAt = Date.now();
          await this.setProgress(userId, versionId, { stage, current, total });
        },
      });

      // Per-user page quota (keeps one account from exhausting a shared deployment).
      if (parsed.pageCount) {
        const [used] = await withUser(
          userId,
          (tx) =>
            tx
              .select({ pages: sum(documentVersions.pageCount) })
              .from(documentVersions)
              .where(and(eq(documentVersions.status, 'ready'), ne(documentVersions.id, versionId))),
          this.db,
        );
        if (Number(used?.pages ?? 0) + parsed.pageCount > env.PAGES_PER_USER) {
          throw new PermanentIngestError(
            `This would take you over your ${env.PAGES_PER_USER}-page limit. Delete some documents and retry.`,
          );
        }
      }

      await this.setProgress(userId, versionId, { stage: 'chunking' });
      const chunks = chunkBlocks(parsed.blocks);
      if (!chunks.length)
        throw new PermanentIngestError('No readable text was found in this file.');

      const embeddings: number[][] = [];
      const batch = 96;
      for (let i = 0; i < chunks.length; i += batch) {
        await this.setProgress(userId, versionId, {
          stage: 'embedding',
          current: i,
          total: chunks.length,
        });
        const slice = chunks.slice(i, i + batch);
        embeddings.push(
          ...(await this.ai.embed(
            slice.map((c) => embeddingInput(doc.title, c)),
            userId,
          )),
        );
      }

      await this.setProgress(userId, versionId, { stage: 'summarizing' });
      let overview: DocumentOverviewDto | null = null;
      try {
        overview = await generateOverview(this.ai, userId, doc.title, chunks);
      } catch (err) {
        // Non-fatal: the document is still fully searchable without an overview.
        logger.warn({ err, versionId }, 'overview generation failed');
      }

      await this.commit(
        userId,
        version.documentId,
        versionId,
        version.versionNo,
        chunks,
        embeddings,
        {
          pageCount: parsed.pageCount,
          overview,
          warnings: parsed.warnings,
        },
      );
      logger.info(
        { versionId, chunks: chunks.length, pages: parsed.pageCount, ms: Date.now() - started },
        'version ingested',
      );
    } catch (err) {
      const permanent =
        err instanceof PermanentIngestError ||
        err instanceof UnreadableDocumentError ||
        err instanceof AppError;
      if (permanent) {
        await this.fail(userId, versionId, (err as Error).message);
        return;
      }
      logger.error({ err, versionId, finalAttempt }, 'ingestion failed');
      if (finalAttempt) {
        await this.fail(
          userId,
          versionId,
          'Processing failed because of a temporary problem. Please retry.',
        );
        return;
      }
      await this.setProgress(userId, versionId, { stage: 'queued' }).catch(() => {});
      throw err;
    }
  }

  /** Writes chunks and makes this version current — all or nothing. */
  private async commit(
    userId: string,
    documentId: string,
    versionId: string,
    versionNo: number,
    chunks: Chunk[],
    embeddings: number[][],
    meta: { pageCount: number | null; overview: DocumentOverviewDto | null; warnings: string[] },
  ) {
    await withUser(
      userId,
      async (tx) => {
        // Lock the version; if it was deleted meanwhile, stop without writing anything.
        const locked = await tx.execute(
          sql`select id from document_versions where id = ${versionId} for update`,
        );
        if (!locked.rows.length) return;

        await tx.delete(chunksTable).where(eq(chunksTable.versionId, versionId));
        const rows = chunks.map((c, i) => ({
          userId,
          documentId,
          versionId,
          ordinal: c.ordinal,
          kind: c.kind,
          headingPath: c.headingPath,
          content: c.content,
          pageStart: c.pageStart,
          pageEnd: c.pageEnd,
          tokenCount: c.tokenCount,
          embedding: embeddings[i]!,
        }));
        for (let i = 0; i < rows.length; i += 200)
          await tx.insert(chunksTable).values(rows.slice(i, i + 200));

        await tx
          .update(documentVersions)
          .set({
            status: 'ready',
            error: null,
            pageCount: meta.pageCount,
            overview: meta.overview,
            readyAt: new Date(),
            progress: {
              stage: 'done',
              ...(meta.warnings.length ? { warnings: meta.warnings } : {}),
            },
          })
          .where(eq(documentVersions.id, versionId));

        // Become current — unless a NEWER version already finished first (out-of-order completion).
        await tx.execute(sql`
          update documents d
             set current_version_id = ${versionId}, updated_at = now()
           where d.id = ${documentId}
             and (d.current_version_id is null
                  or (select v.version_no from document_versions v where v.id = d.current_version_id) < ${versionNo})`);
      },
      this.db,
    );
  }
}
