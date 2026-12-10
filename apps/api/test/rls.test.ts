import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, withUser } from '../src/db/client.js';
import { documents } from '../src/db/schema.js';
import { adminQuery, resetDb } from './helpers.js';

/**
 * Row-level security is the backstop for "nobody else should ever see my documents".
 * These tests run as the least-privilege app role, like production.
 */
describe('row-level security', () => {
  let alice: string;
  let bob: string;

  beforeEach(async () => {
    await resetDb();
    const rows = await adminQuery<{ id: string }>(
      `insert into users (email, password_hash) values ('alice@x.co','h'), ('bob@x.co','h') returning id`,
    );
    alice = rows[0]!.id;
    bob = rows[1]!.id;
    await withUser(alice, (tx) =>
      tx.insert(documents).values({ userId: alice, title: 'Alice secret' }),
    );
  });

  it('shows a user only their own rows', async () => {
    const mine = await withUser(alice, (tx) => tx.select().from(documents));
    const theirs = await withUser(bob, (tx) => tx.select().from(documents));
    expect(mine).toHaveLength(1);
    expect(theirs).toHaveLength(0);
  });

  it('fails closed when a query forgets to set the user', async () => {
    const unscoped = await db.select().from(documents);
    expect(unscoped).toHaveLength(0);
  });

  it("rejects writing rows into someone else's account", async () => {
    await expect(
      withUser(bob, (tx) => tx.insert(documents).values({ userId: alice, title: 'planted' })),
    ).rejects.toThrow();
  });

  it("cannot update or delete another user's rows", async () => {
    await withUser(bob, (tx) => tx.execute(sql`update documents set title = 'pwned'`));
    await withUser(bob, (tx) => tx.execute(sql`delete from documents`));
    const rows = await adminQuery<{ title: string }>('select title from documents');
    expect(rows).toEqual([{ title: 'Alice secret' }]);
  });

  it('connects as a role that cannot bypass RLS', async () => {
    const res = await db.execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`,
    );
    expect(res.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});
