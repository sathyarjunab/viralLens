import pg from 'pg';

/** Creates the test database if needed and applies migrations once per test run. */
export default async function setup() {
  const adminUrl = new URL(process.env.DATABASE_ADMIN_URL!);
  const dbName = adminUrl.pathname.slice(1);
  const maintenance = new URL(adminUrl);
  maintenance.pathname = '/postgres';

  const client = new pg.Client({ connectionString: maintenance.toString() });
  await client.connect();
  const exists = await client.query('select 1 from pg_database where datname = $1', [dbName]);
  if (exists.rowCount === 0) await client.query(`create database "${dbName}"`);
  await client.end();

  const { runMigrations } = await import('../src/db/client.js');
  await runMigrations(adminUrl.toString());
}
