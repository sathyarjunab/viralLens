import { and, asc, count, desc, eq, gte, inArray } from 'drizzle-orm';
import type {
  CitationDto,
  ConversationDetailDto,
  ConversationDto,
  CreateConversationInput,
  MessageDto,
  UpdateConversationInput,
} from '@docchat/shared';
import type { Ai } from '../../ai/openai.js';
import type { UsageTracker } from '../../ai/usage.js';
import { db as defaultDb, withUser, type Db, type UserTx } from '../../db/client.js';
import {
  chunks,
  conversations,
  documents,
  documentVersions,
  messageCitations,
  messages,
  type ConversationRow,
  type MessageRow,
} from '../../db/schema.js';
import { env } from '../../lib/env.js';
import { NotFoundError, QuotaExceededError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { runAgent, type AgentEvent } from '../../rag/agent.js';
import { hybridSearch } from '../../rag/retrieval.js';

const DEFAULT_TITLE = 'New chat';

export interface ChatConfig {
  minSimilarity: number;
  maxExtraSearches: number;
  questionsPerDay: number;
}

function toConversationDto(c: ConversationRow): ConversationDto {
  return {
    id: c.id,
    title: c.title,
    documentIds: c.documentIds ?? null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export class ChatService {
  private readonly config: ChatConfig;

  constructor(
    private readonly ai: Ai,
    private readonly usage: UsageTracker,
    config: Partial<ChatConfig> = {},
    private readonly db: Db = defaultDb,
  ) {
    this.config = {
      minSimilarity: config.minSimilarity ?? env.RAG_MIN_SIMILARITY,
      maxExtraSearches: config.maxExtraSearches ?? env.RAG_MAX_EXTRA_SEARCHES,
      questionsPerDay: config.questionsPerDay ?? env.QUESTIONS_PER_USER_PER_DAY,
    };
  }

  async list(userId: string): Promise<ConversationDto[]> {
    const rows = await withUser(
      userId,
      (tx) => tx.select().from(conversations).orderBy(desc(conversations.updatedAt)).limit(200),
      this.db,
    );
    return rows.map(toConversationDto);
  }

  async create(userId: string, input: CreateConversationInput): Promise<ConversationDto> {
    return withUser(
      userId,
      async (tx) => {
        const scope = input.documentIds?.length
          ? await this.ownedDocumentIds(tx, input.documentIds)
          : null;
        const [row] = await tx
          .insert(conversations)
          .values({
            userId,
            title: input.title || DEFAULT_TITLE,
            documentIds: scope?.length ? scope : null,
          })
          .returning();
        return toConversationDto(row!);
      },
      this.db,
    );
  }

  async update(
    userId: string,
    id: string,
    input: UpdateConversationInput,
  ): Promise<ConversationDto> {
    return withUser(
      userId,
      async (tx) => {
        const patch: Partial<typeof conversations.$inferInsert> = { updatedAt: new Date() };
        if (input.title) patch.title = input.title;
        if (input.documentIds !== undefined) {
          const scope = input.documentIds?.length
            ? await this.ownedDocumentIds(tx, input.documentIds)
            : null;
          patch.documentIds = scope?.length ? scope : null;
        }
        const [row] = await tx
          .update(conversations)
          .set(patch)
          .where(eq(conversations.id, id))
          .returning();
        if (!row) throw new NotFoundError('Conversation');
        return toConversationDto(row);
      },
      this.db,
    );
  }

  async delete(userId: string, id: string): Promise<void> {
    await withUser(
      userId,
      async (tx) => {
        const rows = await tx
          .delete(conversations)
          .where(eq(conversations.id, id))
          .returning({ id: conversations.id });
        if (!rows.length) throw new NotFoundError('Conversation');
      },
      this.db,
    );
  }

  async get(userId: string, id: string): Promise<ConversationDetailDto> {
    return withUser(
      userId,
      async (tx) => {
        const conv = await tx.query.conversations.findFirst({ where: eq(conversations.id, id) });
        if (!conv) throw new NotFoundError('Conversation');
        const rows = await tx
          .select()
          .from(messages)
          .where(eq(messages.conversationId, id))
          .orderBy(asc(messages.createdAt));
        return { ...toConversationDto(conv), messages: await this.hydrate(tx, rows) };
      },
      this.db,
    );
  }

  /**
   * Answers a question in a conversation, streaming progress through `emit`.
   * Returns the persisted assistant message.
   */
  async ask(
    userId: string,
    conversationId: string,
    question: string,
    emit: (e: AgentEvent | { type: 'user_message'; message: MessageDto }) => void,
    signal?: AbortSignal,
  ): Promise<MessageDto> {
    await this.usage.assertWithinBudget();

    const { conv, history, userMessage } = await withUser(
      userId,
      async (tx) => {
        const conv = await tx.query.conversations.findFirst({
          where: eq(conversations.id, conversationId),
        });
        if (!conv) throw new NotFoundError('Conversation');

        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const [asked] = await tx
          .select({ value: count() })
          .from(messages)
          .where(and(eq(messages.role, 'user'), gte(messages.createdAt, since)));
        if ((asked?.value ?? 0) >= this.config.questionsPerDay) {
          throw new QuotaExceededError(
            `You've reached the limit of ${this.config.questionsPerDay} questions in 24 hours. Please try again later.`,
          );
        }

        const previous = await tx
          .select({ role: messages.role, content: messages.content, outcome: messages.outcome })
          .from(messages)
          .where(eq(messages.conversationId, conversationId))
          .orderBy(desc(messages.createdAt))
          .limit(8);
        const [inserted] = await tx
          .insert(messages)
          .values({ userId, conversationId, role: 'user', content: question })
          .returning();
        await tx
          .update(conversations)
          .set({
            updatedAt: new Date(),
            ...(conv.title === DEFAULT_TITLE
              ? { title: question.replace(/\s+/g, ' ').slice(0, 80) }
              : {}),
          })
          .where(eq(conversations.id, conversationId));
        return {
          conv,
          // Failed turns are not useful context.
          history: previous
            .reverse()
            .filter((m) => m.outcome !== 'error')
            .map((m) => ({ role: m.role, content: m.content })),
          userMessage: inserted!,
        };
      },
      this.db,
    );
    emit({ type: 'user_message', message: await this.hydrateOne(userId, userMessage) });

    let result;
    try {
      result = await runAgent(
        {
          ai: this.ai,
          minSimilarity: this.config.minSimilarity,
          maxExtraSearches: this.config.maxExtraSearches,
          search: async (query, documentIds) => {
            const [embedding] = await this.ai.embed([query], userId);
            return withUser(
              userId,
              (tx) => hybridSearch(tx, { userId, query, embedding: embedding!, documentIds }),
              this.db,
            );
          },
          listDocuments: () => this.listReadyDocuments(userId),
        },
        { userId, question, history, scope: conv.documentIds ?? null, signal },
        emit,
      );
    } catch (err) {
      const aborted = signal?.aborted;
      if (!aborted) logger.error({ err, conversationId }, 'answer failed');
      const message = await this.saveAssistant(userId, conversationId, {
        content: aborted
          ? 'Answer stopped.'
          : 'Something went wrong while answering. Please try again.',
        outcome: 'error',
        citations: [],
        meta: {},
      });
      return message;
    }

    return this.saveAssistant(userId, conversationId, {
      content: result.text,
      outcome: result.outcome,
      citations: result.citations.map((c, i) => ({
        marker: i + 1,
        chunkId: c.chunkId,
        versionId: c.versionId,
        documentId: c.documentId,
      })),
      meta: {
        searches: result.searches,
        ...(result.closestDocuments.length
          ? { closestDocumentIds: result.closestDocuments.map((d) => d.id) }
          : {}),
      },
    });
  }

  private async saveAssistant(
    userId: string,
    conversationId: string,
    msg: {
      content: string;
      outcome: 'answered' | 'not_found' | 'error';
      citations: { marker: number; chunkId: string; versionId: string; documentId: string }[];
      meta: MessageRow['meta'];
    },
  ): Promise<MessageDto> {
    return withUser(
      userId,
      async (tx) => {
        const [row] = await tx
          .insert(messages)
          .values({
            userId,
            conversationId,
            role: 'assistant',
            content: msg.content,
            outcome: msg.outcome,
            meta: msg.meta,
          })
          .returning();
        if (msg.citations.length) {
          await tx
            .insert(messageCitations)
            .values(msg.citations.map((c) => ({ ...c, userId, messageId: row!.id })));
        }
        await tx
          .update(conversations)
          .set({ updatedAt: new Date() })
          .where(eq(conversations.id, conversationId));
        return (await this.hydrate(tx, [row!]))[0]!;
      },
      this.db,
    );
  }

  private async hydrateOne(userId: string, row: MessageRow): Promise<MessageDto> {
    return withUser(userId, async (tx) => (await this.hydrate(tx, [row]))[0]!, this.db);
  }

  /**
   * Attaches citations, reading the cited passage live from the chunk. If the document or
   * version was deleted, the citation survives only as "source deleted" — no text is kept.
   */
  private async hydrate(tx: UserTx, rows: MessageRow[]): Promise<MessageDto[]> {
    const ids = rows.filter((r) => r.role === 'assistant').map((r) => r.id);
    const cites = ids.length
      ? await tx
          .select({
            messageId: messageCitations.messageId,
            marker: messageCitations.marker,
            chunkId: chunks.id,
            documentId: documents.id,
            documentTitle: documents.title,
            versionId: documentVersions.id,
            versionNo: documentVersions.versionNo,
            currentVersionId: documents.currentVersionId,
            headingPath: chunks.headingPath,
            pageStart: chunks.pageStart,
            pageEnd: chunks.pageEnd,
            content: chunks.content,
          })
          .from(messageCitations)
          .leftJoin(chunks, eq(chunks.id, messageCitations.chunkId))
          .leftJoin(documentVersions, eq(documentVersions.id, messageCitations.versionId))
          .leftJoin(documents, eq(documents.id, messageCitations.documentId))
          .where(inArray(messageCitations.messageId, ids))
          .orderBy(asc(messageCitations.marker))
      : [];

    const byMessage = new Map<string, CitationDto[]>();
    for (const c of cites) {
      const deleted = !c.chunkId;
      const dto: CitationDto = {
        marker: c.marker,
        chunkId: c.chunkId,
        documentId: deleted ? null : c.documentId,
        documentTitle: deleted ? null : c.documentTitle,
        versionId: deleted ? null : c.versionId,
        versionNo: deleted ? null : c.versionNo,
        isCurrentVersion: !deleted && c.currentVersionId === c.versionId,
        pageStart: deleted ? null : c.pageStart,
        pageEnd: deleted ? null : c.pageEnd,
        headingPath: deleted ? null : c.headingPath,
        excerpt: deleted ? null : c.content,
        deleted,
      };
      byMessage.set(c.messageId, [...(byMessage.get(c.messageId) ?? []), dto]);
    }

    // Resolve "closest documents" titles live; documents deleted since are simply left out.
    const closestIds = [...new Set(rows.flatMap((r) => r.meta.closestDocumentIds ?? []))];
    const titles = new Map(
      closestIds.length
        ? (
            await tx
              .select({ id: documents.id, title: documents.title })
              .from(documents)
              .where(inArray(documents.id, closestIds))
          ).map((d) => [d.id, d.title])
        : [],
    );

    return rows.map((r) => {
      const citations = byMessage.get(r.id) ?? [];
      const { closestDocumentIds, ...meta } = r.meta;
      const closest = (closestDocumentIds ?? [])
        .filter((id) => titles.has(id))
        .map((id) => ({ id, title: titles.get(id)! }));
      return {
        id: r.id,
        role: r.role,
        content: r.content,
        outcome: r.outcome,
        citations,
        meta: {
          ...meta,
          ...(closest.length ? { closestDocuments: closest } : {}),
          ...(citations.some((c) => c.deleted) ? { sourcesDeleted: true } : {}),
        },
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  private async ownedDocumentIds(tx: UserTx, ids: string[]): Promise<string[]> {
    const rows = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(inArray(documents.id, ids));
    return rows.map((r) => r.id);
  }

  private async listReadyDocuments(userId: string) {
    return withUser(
      userId,
      async (tx) => {
        const rows = await tx
          .select({ id: documents.id, title: documents.title, overview: documentVersions.overview })
          .from(documents)
          .innerJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
          .orderBy(desc(documents.updatedAt))
          .limit(100);
        return rows.map((r) => ({
          id: r.id,
          title: r.title,
          documentType: r.overview?.documentType ?? null,
          summary: r.overview?.summary?.split(/(?<=\.)\s/)[0] ?? null,
        }));
      },
      this.db,
    );
  }

  /** Questions asked in the last 24h, for showing remaining quota. */
  async questionsUsed(userId: string): Promise<number> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [row] = await withUser(
      userId,
      (tx) =>
        tx
          .select({ value: count() })
          .from(messages)
          .where(and(eq(messages.role, 'user'), gte(messages.createdAt, since))),
      this.db,
    );
    return row?.value ?? 0;
  }

  get limits() {
    return { questionsPerDay: this.config.questionsPerDay };
  }
}
