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
import { LocalStorage } from '../src/lib/storage.js';
import { documentsRoutes } from '../src/modules/documents/documents.routes.js';
import { DocumentsService } from '../src/modules/documents/documents.service.js';
import { FakeAi, ManualQueue } from './fakes.js';

export const TEST_STORAGE_DIR = './data/test-uploads';

export function buildHarness() {
  const ai = new FakeAi();
  const queue = new ManualQueue();
  const storage = new LocalStorage(TEST_STORAGE_DIR);
  const usage = new UsageTracker();
  const documents = new DocumentsService(storage, queue);
  const ingest = new IngestService(storage, ai, usage);
  const auth = new AuthService();
  const app = createApp({
    auth,
    routes: { '/documents': documentsRoutes(documents) },
  });
  /** Runs all queued ingestion jobs (in order unless `reverse`). */
  const drain = async (opts: { reverse?: boolean } = {}) => {
    const jobs = queue.take();
    if (opts.reverse) jobs.reverse();
    for (const job of jobs) await ingest.process(job);
  };
  return { app, ai, queue, storage, documents, ingest, usage, auth, drain };
}

export function uploadFile(agent: Agent, buffer: Buffer, filename: string, documentId?: string) {
  return agent
    .post(documentId ? `/api/documents/${documentId}/versions` : '/api/documents')
    .set('origin', ORIGIN)
    .attach('file', buffer, filename);
}
