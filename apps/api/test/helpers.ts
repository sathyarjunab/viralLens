import type { Express } from 'express';
import pg from 'pg';
import request from 'supertest';
import TestAgent from 'supertest/lib/agent.js';
import { createApp, type AppDeps } from '../src/app.js';
import { AuthService } from '../src/modules/auth/auth.service.js';

export const ORIGIN = 'http://localhost:3000';

const CONTENT_TABLES = [
  'message_citations',
  'messages',
  'conversations',
  'chunks',
  'stored_files',
  'document_versions',
  'documents',
  'sessions',
  'usage_events',
  'users',
];

/** Wipes all app tables (as the owner, bypassing RLS). */
export async function resetDb(): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await client.connect();
  try {
    await client.query(`truncate ${CONTENT_TABLES.join(', ')} restart identity cascade`);
  } finally {
    await client.end();
  }
}

export async function adminQuery<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
}

export function buildTestApp(overrides: Partial<AppDeps> = {}): Express {
  return createApp({ auth: new AuthService(), routes: {}, ...overrides });
}

export type Agent = InstanceType<typeof TestAgent>;

/** Signs up a fresh user and returns a cookie-carrying agent. */
export async function signedInAgent(
  app: Express,
  email = `user-${Math.random().toString(36).slice(2)}@example.com`,
): Promise<{ agent: Agent; userId: string; email: string }> {
  const agent = request.agent(app);
  const res = await agent
    .post('/api/auth/signup')
    .set('origin', ORIGIN)
    .send({ email, password: 'a-long-test-password' })
    .expect(201);
  return { agent, userId: res.body.user.id as string, email };
}

// ---------------------------------------------------------------------------------------------
// Full harness: real DB, real storage (temp dir), fake AI, manual queue.
// ---------------------------------------------------------------------------------------------
import { UsageTracker } from '../src/ai/usage.js';
import { IngestService } from '../src/ingest/ingest.service.js';
import { LocalStorage, type Storage } from '../src/lib/storage.js';
import { documentsRoutes } from '../src/modules/documents/documents.routes.js';
import { DocumentsService } from '../src/modules/documents/documents.service.js';
import { accountRoutes } from '../src/modules/account/account.routes.js';
import { chatRoutes } from '../src/modules/chat/chat.routes.js';
import { ChatService } from '../src/modules/chat/chat.service.js';
import { FakeAi, ManualQueue } from './fakes.js';

export const TEST_STORAGE_DIR = './data/test-uploads';

export function buildHarness(opts: { storage?: Storage } = {}) {
  const ai = new FakeAi();
  const queue = new ManualQueue();
  const storage = opts.storage ?? new LocalStorage(TEST_STORAGE_DIR);
  const usage = new UsageTracker();
  const documents = new DocumentsService(storage, queue);
  const ingest = new IngestService(storage, ai, usage);
  const auth = new AuthService();
  // Fake bag-of-words embeddings score lower than real ones, so the gate is calibrated for them.
  const chat = new ChatService(ai, usage, {
    minSimilarity: 0.2,
    maxExtraSearches: 2,
    questionsPerDay: 5,
  });
  const app = createApp({
    auth,
    routes: {
      '/documents': documentsRoutes(documents),
      '/conversations': chatRoutes(chat),
      '/account': accountRoutes({ auth, storage, chat }),
    },
  });
  /** Runs all queued ingestion jobs (in order unless `reverse`). */
  const drain = async (opts: { reverse?: boolean } = {}) => {
    const jobs = queue.take();
    if (opts.reverse) jobs.reverse();
    for (const job of jobs) await ingest.process(job);
  };
  return { app, ai, queue, storage, documents, ingest, usage, auth, chat, drain };
}

export function uploadFile(agent: Agent, buffer: Buffer, filename: string, documentId?: string) {
  return agent
    .post(documentId ? `/api/documents/${documentId}/versions` : '/api/documents')
    .set('origin', ORIGIN)
    .attach('file', buffer, filename);
}

/** Parses a Server-Sent Events body into its JSON events. */
export function parseSse(body: string): Array<{ type: string } & Record<string, unknown>> {
  return body
    .split('\n\n')
    .map((block) => block.split('\n').find((l) => l.startsWith('data: ')))
    .filter((l): l is string => !!l)
    .map((l) => JSON.parse(l.slice(6)));
}

/** POSTs a question and returns the parsed SSE events. */
export async function ask(agent: Agent, conversationId: string, question: string) {
  const res = await agent
    .post(`/api/conversations/${conversationId}/messages`)
    .set('origin', ORIGIN)
    .send({ question })
    .buffer(true)
    .parse((r, cb) => {
      let data = '';
      r.setEncoding('utf8');
      r.on('data', (c: string) => (data += c));
      r.on('end', () => cb(null, data));
    });
  return {
    status: res.status,
    events: res.status === 200 ? parseSse(res.body as string) : [],
    body: res.body,
  };
}
