import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { APP_DB_ROLE, env } from '../lib/env.js';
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
    if (env.APP_DB_PASSWORD) await ensureAppRole(adminPool, env.APP_DB_PASSWORD, 'role');
    await migrate(drizzle(adminPool), { migrationsFolder });
    if (env.APP_DB_PASSWORD) await ensureAppRole(adminPool, env.APP_DB_PASSWORD, 'grants');
    logger.info('database migrations applied');
  } finally {
    await adminPool.end();
  }
}

/**
 * Creates (or updates the password of) the least-privilege role the app connects as, and grants
 * it access to the app's tables. Used on managed Postgres where docker/postgres/init can't run.
 * The role is not a superuser, cannot bypass RLS and owns nothing, so every policy applies to it.
 */
async function ensureAppRole(
  adminPool: pg.Pool,
  password: string,
  step: 'role' | 'grants',
): Promise<void> {
  const client = await adminPool.connect();
  try {
    const role = client.escapeIdentifier(APP_DB_ROLE);
    if (step === 'role') {
      const exists = await client.query('select 1 from pg_roles where rolname = $1', [APP_DB_ROLE]);
      const pw = client.escapeLiteral(password);
      await client.query(
        exists.rowCount
          ? `ALTER ROLE ${role} WITH LOGIN PASSWORD ${pw}`
          : `CREATE ROLE ${role} LOGIN PASSWORD ${pw} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
      return;
    }
    const { rows } = await client.query<{ db: string }>('select current_database() as db');
    await client.query(
      `GRANT CONNECT ON DATABASE ${client.escapeIdentifier(rows[0]!.db)} TO ${role}`,
    );
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await client.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
    );
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
    await client.query(`GRANT EXECUTE ON FUNCTION app_current_user_id() TO ${role}`);
    logger.info({ role: APP_DB_ROLE }, 'least-privilege database role ready');
  } finally {
    client.release();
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
