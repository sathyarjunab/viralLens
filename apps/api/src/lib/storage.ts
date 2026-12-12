import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { UserTx } from '../db/client.js';
import { env } from './env.js';

/**
 * Where original uploaded files live. Keys are always `users/<userId>/...` so a whole account
 * can be wiped by prefix.
 */
export interface Storage {
  /**
   * `tx` is the caller's user-scoped transaction. Drivers that store files in the database
   * write inside it, so the file and its row commit (or roll back) together; others ignore it.
   */
  put(key: string, data: Buffer, contentType: string, tx?: UserTx): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}

const SAFE_KEY = /^users\/[0-9a-f-]{36}(\/[0-9a-f-]{36}){0,2}(\/[\w.-]+)?$/;

export function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key) || key.includes('..')) throw new Error('Invalid storage key');
}

export function userPrefix(userId: string): string {
  return `users/${userId}`;
}

export function versionKey(userId: string, documentId: string, versionId: string): string {
  return `users/${userId}/${documentId}/${versionId}`;
}

export class LocalStorage implements Storage {
  constructor(private readonly root: string) {}

  private resolve(key: string): string {
    assertSafeKey(key);
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root))) throw new Error('Invalid storage key');
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data, { mode: 0o600 });
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(this.resolve(prefix), { recursive: true, force: true });
  }
}

export async function createStorage(): Promise<Storage> {
  if (env.STORAGE_DRIVER === 'postgres') {
    const { PostgresStorage } = await import('./storage-postgres.js');
    return new PostgresStorage();
  }
  if (env.STORAGE_DRIVER === 's3') {
    const { S3Storage } = await import('./storage-s3.js');
    return new S3Storage();
  }
  return new LocalStorage(env.STORAGE_LOCAL_DIR);
}
