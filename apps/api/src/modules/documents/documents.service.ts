import { createHash } from 'node:crypto';
import path from 'node:path';
import { and, count, desc, eq, inArray, max, sql } from 'drizzle-orm';
import {
  LIMITS,
  type DocumentDetailDto,
  type DocumentDto,
  type UploadResultDto,
} from '@docchat/shared';
import { withUser, type Db, type UserTx, db as defaultDb } from '../../db/client.js';
import {
  documents,
  documentVersions,
  messageCitations,
  messages,
  type DocumentRow,
  type DocumentVersionRow,
} from '../../db/schema.js';
import { detectFileKind, MIME_BY_KIND } from '../../ingest/parse.js';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  QuotaExceededError,
} from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { IngestQueue } from '../../lib/queue.js';
import { versionKey, type Storage } from '../../lib/storage.js';
import { toDocumentDetailDto, toDocumentDto } from './documents.mapper.js';

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
}

function titleFromFilename(filename: string): string {
  const base = path.basename(filename, path.extname(filename));
  return (
    base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Untitled document'
  );
}

function safeFilename(filename: string): string {
  const base = path
    .basename(filename)
    .replace(/[^\w.\- ()]+/g, '_')
    .slice(0, 200);
  return base || 'document';
}

/** What a redacted answer says instead. Its question (the user's own words) is kept. */
export const REDACTED_ANSWER =
  'This answer was removed because a document it was based on has been deleted.';

/**
 * "Delete means gone": an answer is content taken from the documents it cites, so answers that
 * cited a deleted document or version are redacted in the same transaction as the delete.
 */
async function redactAnswersCiting(
  tx: UserTx,
  where: { documentId: string } | { versionId: string },
): Promise<number> {
  const cited = await tx
    .selectDistinct({ messageId: messageCitations.messageId })
    .from(messageCitations)
    .where(
      'documentId' in where
        ? eq(messageCitations.documentId, where.documentId)
        : eq(messageCitations.versionId, where.versionId),
    );
  const ids = cited.map((c) => c.messageId);
  if (!ids.length) return 0;
  await tx.delete(messageCitations).where(inArray(messageCitations.messageId, ids));
  await tx
    .update(messages)
    .set({ content: REDACTED_ANSWER, outcome: 'not_found', meta: { redacted: true } })
    .where(inArray(messages.id, ids));
  return ids.length;
}

export class DocumentsService {
  constructor(
    private readonly storage: Storage,
    private readonly queue: IngestQueue,
    private readonly db: Db = defaultDb,
  ) {}

  /**
   * Stores an upload and queues it for processing. With `documentId` it becomes the next version
   * of that document; the current version keeps answering until the new one is fully processed.
   */
  async upload(userId: string, file: UploadedFile, documentId?: string): Promise<UploadResultDto> {
    if (!file.buffer.length) throw new BadRequestError('The file is empty');
    const kind = await detectFileKind(file.buffer, file.originalname);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const filename = safeFilename(file.originalname);

    const result = await withUser(
      userId,
      async (tx) => {
        let doc: DocumentRow | undefined;
        if (documentId) {
          doc = await tx.query.documents.findFirst({ where: eq(documents.id, documentId) });
          if (!doc) throw new NotFoundError('Document');
          // Lock the document row so two concurrent uploads get distinct version numbers.
          await tx.execute(sql`select 1 from documents where id = ${doc.id} for update`);

          const latest = await tx.query.documentVersions.findFirst({
            where: eq(documentVersions.documentId, doc.id),
            orderBy: desc(documentVersions.versionNo),
          });
          if (latest && latest.sha256 === sha256 && latest.status !== 'failed') {
            return { outcome: 'duplicate' as const, doc, version: null };
          }
        } else {
          const [{ value: docCount } = { value: 0 }] = await tx
            .select({ value: count() })
            .from(documents);
          if (docCount >= LIMITS.maxDocumentsPerUser) {
            throw new QuotaExceededError(
              `You can keep up to ${LIMITS.maxDocumentsPerUser} documents. Delete one to upload another.`,
            );
          }
          // Same bytes already uploaded as the current version of a document: don't duplicate.
          const same = await tx
            .select({ doc: documents })
            .from(documents)
            .innerJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
            .where(eq(documentVersions.sha256, sha256))
            .limit(1);
          if (same[0]) return { outcome: 'duplicate' as const, doc: same[0].doc, version: null };

          [doc] = await tx
            .insert(documents)
            .values({ userId, title: titleFromFilename(filename) })
            .returning();
        }

        const [{ value: maxNo } = { value: 0 }] = await tx
          .select({ value: max(documentVersions.versionNo) })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, doc!.id));
        const versionId = crypto.randomUUID();
        const storageKey = versionKey(userId, doc!.id, versionId);
        const [version] = await tx
          .insert(documentVersions)
          .values({
            id: versionId,
            userId,
            documentId: doc!.id,
            versionNo: (maxNo ?? 0) + 1,
            filename,
            mimeType: MIME_BY_KIND[kind],
            sizeBytes: file.buffer.length,
            sha256,
            storageKey,
            status: 'queued',
            progress: { stage: 'queued' },
          })
          .returning();
        await tx.update(documents).set({ updatedAt: new Date() }).where(eq(documents.id, doc!.id));
        // Written inside the transaction: if storage fails, no row points at a missing file
        // (with the postgres driver the file is part of the same transaction).
        await this.storage.put(storageKey, file.buffer, MIME_BY_KIND[kind], tx);
        return {
          outcome: documentId ? ('new_version' as const) : ('created' as const),
          doc: doc!,
          version,
        };
      },
      this.db,
    );

    if (result.version) {
      await this.queue.enqueue({ userId, documentId: result.doc.id, versionId: result.version.id });
    }
    return { outcome: result.outcome, document: await this.get(userId, result.doc.id) };
  }

  private async loadVersions(tx: UserTx, docIds: string[]) {
    if (!docIds.length) return new Map<string, DocumentVersionRow[]>();
    const rows = await tx
      .select()
      .from(documentVersions)
      .where(inArray(documentVersions.documentId, docIds))
      .orderBy(desc(documentVersions.versionNo));
    const byDoc = new Map<string, DocumentVersionRow[]>();
    for (const v of rows) byDoc.set(v.documentId, [...(byDoc.get(v.documentId) ?? []), v]);
    return byDoc;
  }

  async list(userId: string): Promise<DocumentDto[]> {
    return withUser(
      userId,
      async (tx) => {
        const docs = await tx.select().from(documents).orderBy(desc(documents.updatedAt));
        const versions = await this.loadVersions(
          tx,
          docs.map((d) => d.id),
        );
        return docs
          .filter((d) => versions.get(d.id)?.length)
          .map((d) => toDocumentDto(d, versions.get(d.id)!));
      },
      this.db,
    );
  }

  async get(userId: string, documentId: string): Promise<DocumentDetailDto> {
    return withUser(
      userId,
      async (tx) => {
        const doc = await tx.query.documents.findFirst({ where: eq(documents.id, documentId) });
        if (!doc) throw new NotFoundError('Document');
        const versions = (await this.loadVersions(tx, [doc.id])).get(doc.id) ?? [];
        if (!versions.length) throw new NotFoundError('Document');
        return toDocumentDetailDto(doc, versions);
      },
      this.db,
    );
  }

  async rename(userId: string, documentId: string, title: string): Promise<DocumentDetailDto> {
    await withUser(
      userId,
      async (tx) => {
        const updated = await tx
          .update(documents)
          .set({ title, updatedAt: new Date() })
          .where(eq(documents.id, documentId))
          .returning({ id: documents.id });
        if (!updated.length) throw new NotFoundError('Document');
      },
      this.db,
    );
    return this.get(userId, documentId);
  }

  /**
   * Permanently deletes a document: every version, chunk, embedding and overview (via cascade),
   * and the original files. Citations in past answers lose their link and show "source deleted".
   */
  async delete(userId: string, documentId: string): Promise<void> {
    const keys = await withUser(
      userId,
      async (tx) => {
        const versions = await tx
          .select({ key: documentVersions.storageKey })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, documentId));
        await redactAnswersCiting(tx, { documentId });
        const deleted = await tx
          .delete(documents)
          .where(eq(documents.id, documentId))
          .returning({ id: documents.id });
        if (!deleted.length) throw new NotFoundError('Document');
        return versions.map((v) => v.key);
      },
      this.db,
    );
    await this.deleteFiles(keys);
  }

  /** Deletes an old (superseded or failed) version. The current version can't be deleted on its own. */
  async deleteVersion(
    userId: string,
    documentId: string,
    versionId: string,
  ): Promise<DocumentDetailDto | null> {
    const key = await withUser(
      userId,
      async (tx) => {
        const doc = await tx.query.documents.findFirst({ where: eq(documents.id, documentId) });
        if (!doc) throw new NotFoundError('Document');
        if (doc.currentVersionId === versionId) {
          throw new ConflictError(
            'This is the version used for answers. Upload a newer version first, or delete the whole document.',
            'current_version',
          );
        }
        await redactAnswersCiting(tx, { versionId });
        const [version] = await tx
          .delete(documentVersions)
          .where(
            and(eq(documentVersions.id, versionId), eq(documentVersions.documentId, documentId)),
          )
          .returning({ key: documentVersions.storageKey });
        if (!version) throw new NotFoundError('Version');
        const remaining = await tx
          .select({ value: count() })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, documentId));
        // A document whose only version failed and was removed has nothing left.
        if (!remaining[0]?.value) await tx.delete(documents).where(eq(documents.id, documentId));
        return version.key;
      },
      this.db,
    );
    await this.deleteFiles([key]);
    // Null when that was the document's last version and the document went with it.
    return this.get(userId, documentId).catch((err: unknown) => {
      if (err instanceof NotFoundError) return null;
      throw err;
    });
  }

  async retry(userId: string, documentId: string, versionId: string): Promise<DocumentDetailDto> {
    await withUser(
      userId,
      async (tx) => {
        const updated = await tx
          .update(documentVersions)
          .set({ status: 'queued', error: null, progress: { stage: 'queued' } })
          .where(
            and(
              eq(documentVersions.id, versionId),
              eq(documentVersions.documentId, documentId),
              eq(documentVersions.status, 'failed'),
            ),
          )
          .returning({ id: documentVersions.id });
        if (!updated.length)
          throw new ConflictError('Only failed versions can be retried', 'not_failed');
      },
      this.db,
    );
    await this.queue.enqueue({ userId, documentId, versionId });
    return this.get(userId, documentId);
  }

  /** The original file, for viewing a cited page. Defaults to the current version. */
  async getFile(
    userId: string,
    documentId: string,
    versionId?: string,
  ): Promise<{ data: Buffer; filename: string; mimeType: string }> {
    const version = await withUser(
      userId,
      async (tx) => {
        const doc = await tx.query.documents.findFirst({ where: eq(documents.id, documentId) });
        if (!doc) throw new NotFoundError('Document');
        const id = versionId ?? doc.currentVersionId;
        if (!id) throw new NotFoundError('File');
        return tx.query.documentVersions.findFirst({
          where: and(eq(documentVersions.id, id), eq(documentVersions.documentId, documentId)),
        });
      },
      this.db,
    );
    if (!version) throw new NotFoundError('File');
    return {
      data: await this.storage.get(version.storageKey),
      filename: version.filename,
      mimeType: version.mimeType,
    };
  }

  private async deleteFiles(keys: string[]): Promise<void> {
    for (const key of keys) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await this.storage.delete(key);
          break;
        } catch (err) {
          // Only ids are logged — the key is users/<id>/<id>/<id>.
          if (attempt === 3) logger.error({ err, key }, 'failed to delete stored file');
          else await new Promise((r) => setTimeout(r, 200 * attempt));
        }
      }
    }
  }
}
