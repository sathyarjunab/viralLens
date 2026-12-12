import { eq } from 'drizzle-orm';
import { db as defaultDb, withUser, type Db, type UserTx } from '../db/client.js';
import { storedFiles } from '../db/schema.js';
import { NotFoundError } from './errors.js';
import { assertSafeKey, type Storage } from './storage.js';

const VERSION_KEY = /^users\/([0-9a-f-]{36})\/[0-9a-f-]{36}\/([0-9a-f-]{36})$/;
const USER_PREFIX = /^users\/([0-9a-f-]{36})$/;

function parseVersionKey(key: string): { userId: string; versionId: string } {
  assertSafeKey(key);
  const m = VERSION_KEY.exec(key);
  if (!m) throw new Error('Invalid storage key');
  return { userId: m[1]!, versionId: m[2]! };
}

/**
 * Original files stored in Postgres (table stored_files, row-level security like every other
 * content table). No separate object store to run, secure or clean up:
 *  - an upload writes the file in the same transaction that creates its version row;
 *  - deleting a version, a document or an account removes the file in that same transaction
 *    through the foreign-key cascade, so a file can never outlive its rows.
 * Suited to demo and small deployments; use STORAGE_DRIVER=s3 when files outgrow the database.
 */
export class PostgresStorage implements Storage {
  constructor(private readonly db: Db = defaultDb) {}

  async put(key: string, data: Buffer, _contentType: string, tx?: UserTx): Promise<void> {
    const { userId, versionId } = parseVersionKey(key);
    const write = (t: UserTx) =>
      t
        .insert(storedFiles)
        .values({ versionId, userId, data })
        .onConflictDoUpdate({ target: storedFiles.versionId, set: { data } });
    if (tx) await write(tx);
    else await withUser(userId, write, this.db);
  }

  async get(key: string): Promise<Buffer> {
    const { userId, versionId } = parseVersionKey(key);
    const row = await withUser(
      userId,
      (tx) =>
        tx.query.storedFiles.findFirst({
          where: eq(storedFiles.versionId, versionId),
          columns: { data: true },
        }),
      this.db,
    );
    if (!row) throw new NotFoundError('File');
    return row.data;
  }

  /** Usually a no-op: the version row's deletion already cascaded to the file. */
  async delete(key: string): Promise<void> {
    const { userId, versionId } = parseVersionKey(key);
    await withUser(
      userId,
      (tx) => tx.delete(storedFiles).where(eq(storedFiles.versionId, versionId)),
      this.db,
    );
  }

  async deletePrefix(prefix: string): Promise<void> {
    assertSafeKey(prefix);
    const m = USER_PREFIX.exec(prefix);
    if (!m) throw new Error('Only whole-account prefixes can be deleted');
    const userId = m[1]!;
    await withUser(
      userId,
      (tx) => tx.delete(storedFiles).where(eq(storedFiles.userId, userId)),
      this.db,
    );
  }
}
