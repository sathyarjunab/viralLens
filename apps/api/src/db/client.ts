import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;
/** A transaction scoped to one user by `withUser`. Content queries take this, never `Db`. */
export type UserTx = Parameters<Parameters<Db['transaction']>[0]>[0] & { readonly __scoped: true };

export function createPool(connectionString: string, max = 10): pg.Pool {
  const pool = new pg.Pool({ connectionString, max, idleTimeoutMillis: 30_000 });
  pool.on('error', (err) => logger.error({ err }, 'postgres pool error'));
  return pool;
}

export const pool = createPool(env.DATABASE_URL);
export const db: Db = drizzle(pool, { schema });

/**
 * Runs `fn` in a transaction where Postgres row-level security only exposes `userId`'s rows.
 * Every read or write of user content goes through here.
 */
export async function withUser<T>(
  userId: string,
  fn: (tx: UserTx) => Promise<T>,
  database: Db = db,
): Promise<T> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return fn(tx as UserTx);
  });
}

/** Applies SQL migrations as the table owner. */
export async function runMigrations(adminUrl = env.DATABASE_ADMIN_URL): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/db → ../../drizzle in dev; dist/db → ../../drizzle in the image
  const migrationsFolder = path.resolve(here, '../../drizzle');
  const adminPool = createPool(adminUrl, 1);
  try {
    await migrate(drizzle(adminPool), { migrationsFolder });
    logger.info('database migrations applied');
  } finally {
    await adminPool.end();
  }
}

/**
 * RLS is bypassed by superusers and roles with BYPASSRLS. Refuse to run like that in production,
 * because tenant isolation would then rest on application code alone.
 */
export async function assertSafeDbRole(database: Db = db): Promise<void> {
  const result = await database.execute<{
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolname: string;
  }>(sql`select rolname, rolsuper, rolbypassrls from pg_roles where rolname = current_user`);
  const role = result.rows[0];
  if (role && (role.rolsuper || role.rolbypassrls)) {
    const msg = `Database role "${role.rolname}" bypasses row-level security. Connect as a least-privilege role (see docker/postgres/init).`;
    if (env.NODE_ENV === 'production') throw new Error(msg);
    logger.warn(msg);
  }
}
