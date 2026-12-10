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
