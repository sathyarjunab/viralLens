import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import type { DocumentOverviewDto, IngestProgress, MessageMetaDto } from '@docchat/shared';

/**
 * Message metadata as stored. Document titles are never stored (only ids, resolved when read),
 * so nothing about a deleted document lingers in chat history.
 */
export type StoredMessageMeta = Omit<MessageMetaDto, 'closestDocuments' | 'sourcesDeleted'> & {
  closestDocumentIds?: string[];
};

export const EMBEDDING_DIMENSIONS = 1536;

const citext = customType<{ data: string }>({ dataType: () => 'citext' });
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
};

// ---------------------------------------------------------------------------------------------
// Auth tables. Not under RLS: login has to look users up before we know who they are.
// Only the auth module touches them.
// ---------------------------------------------------------------------------------------------

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: citext('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  ...timestamps,
});

export const sessions = pgTable(
  'sessions',
  {
    /** sha256 of the cookie token — a DB leak does not leak usable session tokens. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps,
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// ---------------------------------------------------------------------------------------------
// User content. Every table carries user_id and is protected by an RLS policy
// (see drizzle/0001_rls.sql). Access only through withUser().
// ---------------------------------------------------------------------------------------------

export const versionStatus = pgEnum('version_status', ['queued', 'processing', 'ready', 'failed']);

export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** The ONLY version retrieval reads from. Flipped atomically when a newer version is ready. */
    currentVersionId: uuid('current_version_id').references(
      (): AnyPgColumn => documentVersions.id,
      { onDelete: 'set null' },
    ),
    ...timestamps,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('documents_user_idx').on(t.userId, t.updatedAt)],
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionNo: integer('version_no').notNull(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    status: versionStatus('status').notNull().default('queued'),
    progress: jsonb('progress').$type<IngestProgress>(),
    error: text('error'),
    pageCount: integer('page_count'),
    overview: jsonb('overview').$type<DocumentOverviewDto>(),
    ...timestamps,
    readyAt: timestamp('ready_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('document_versions_doc_no_uq').on(t.documentId, t.versionNo),
    index('document_versions_user_idx').on(t.userId),
    index('document_versions_sha_idx').on(t.userId, t.sha256),
  ],
);

/**
 * Original uploaded files, when STORAGE_DRIVER=postgres. One row per version; deleting the version
 * (or the document, or the account) removes the file in the same transaction via the cascade.
 */
export const storedFiles = pgTable(
  'stored_files',
  {
    versionId: uuid('version_id')
      .primaryKey()
      .references(() => documentVersions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    data: bytea('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('stored_files_user_idx').on(t.userId)],
);

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionId: uuid('version_id')
      .notNull()
      .references(() => documentVersions.id, { onDelete: 'cascade' }),
    ordinal: integer('ordinal').notNull(),
    kind: text('kind', { enum: ['text', 'table'] }).notNull(),
    headingPath: text('heading_path'),
    content: text('content').notNull(),
    pageStart: integer('page_start'),
    pageEnd: integer('page_end'),
    tokenCount: integer('token_count').notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    tsv: tsvector('tsv').generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(heading_path, '') || ' ' || content)`,
    ),
  },
  (t) => [
    index('chunks_version_idx').on(t.versionId, t.ordinal),
    index('chunks_user_idx').on(t.userId),
    index('chunks_embedding_hnsw').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('chunks_tsv_gin').using('gin', t.tsv),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** Null = all documents. */
    documentIds: uuid('document_ids').array(),
    ...timestamps,
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('conversations_user_idx').on(t.userId, t.updatedAt)],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull(),
    outcome: text('outcome', { enum: ['answered', 'not_found', 'error'] }),
    meta: jsonb('meta').$type<StoredMessageMeta>().notNull().default({}),
    ...timestamps,
  },
  (t) => [
    index('messages_conversation_idx').on(t.conversationId, t.createdAt),
    index('messages_user_day_idx').on(t.userId, t.createdAt),
  ],
);

/**
 * Citations point at chunks — they never copy document text. When a document or version is
 * deleted, the references become NULL and the UI shows "source deleted".
 */
export const messageCitations = pgTable(
  'message_citations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    marker: integer('marker').notNull(),
    chunkId: uuid('chunk_id').references(() => chunks.id, { onDelete: 'set null' }),
    versionId: uuid('version_id').references(() => documentVersions.id, { onDelete: 'set null' }),
    documentId: uuid('document_id').references(() => documents.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('message_citations_message_idx').on(t.messageId),
    index('message_citations_chunk_idx').on(t.chunkId),
  ],
);

/**
 * Token usage for cost control (daily spend cap). Contains no document content; user_id is
 * nulled when an account is deleted so only anonymous totals remain.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull().default('0'),
    ...timestamps,
  },
  (t) => [index('usage_events_created_idx').on(t.createdAt)],
);

export type User = typeof users.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type DocumentVersionRow = typeof documentVersions.$inferSelect;
export type ChunkRow = typeof chunks.$inferSelect;
export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
