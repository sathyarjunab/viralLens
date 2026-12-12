import { beforeEach, describe, expect, it } from 'vitest';
import { withUser } from '../src/db/client.js';
import { storedFiles } from '../src/db/schema.js';
import { PostgresStorage } from '../src/lib/storage-postgres.js';
import { buildPolicyPdf, POLICY_V2 } from './fixtures/builders.js';
import { adminQuery, buildHarness, ORIGIN, resetDb, signedInAgent, uploadFile } from './helpers.js';

/** STORAGE_DRIVER=postgres: files live in stored_files and share their rows' lifecycle. */
describe('postgres file storage', () => {
  const h = buildHarness({ storage: new PostgresStorage() });
  beforeEach(resetDb);

  const fileCount = async (userId: string) =>
    Number(
      (
        await adminQuery<{ n: string }>(
          'select count(*) as n from stored_files where user_id = $1',
          [userId],
        )
      )[0]!.n,
    );

  it('stores the upload, ingests from it and serves the exact bytes back', async () => {
    const { agent, userId } = await signedInAgent(h.app);
    const pdf = await buildPolicyPdf();
    const res = await uploadFile(agent, pdf, 'handbook.pdf').expect(201);
    expect(await fileCount(userId)).toBe(1);

    await h.drain();
    const doc = (await agent.get(`/api/documents/${res.body.document.id}`)).body.document;
    expect(doc.latestVersion.status).toBe('ready');

    const file = await agent
      .get(`/api/documents/${doc.id}/file`)
      .buffer(true)
      .parse((r, cb) => {
        const parts: Buffer[] = [];
        r.on('data', (c: Buffer) => parts.push(c));
        r.on('end', () => cb(null, Buffer.concat(parts)));
      })
      .expect(200);
    expect(Buffer.compare(file.body as Buffer, pdf)).toBe(0);
  });

  it('keeps files private: other users get 404 and RLS hides the row', async () => {
    const alice = await signedInAgent(h.app, 'alice@example.com');
    const bob = await signedInAgent(h.app, 'bob@example.com');
    const res = await uploadFile(alice.agent, await buildPolicyPdf(), 'secret.pdf').expect(201);

    await bob.agent.get(`/api/documents/${res.body.document.id}/file`).expect(404);
    expect(await withUser(bob.userId, (tx) => tx.select().from(storedFiles))).toHaveLength(0);
    expect(await withUser(alice.userId, (tx) => tx.select().from(storedFiles))).toHaveLength(1);
  });

  it('deleting a version, a document or the account removes the files with the rows', async () => {
    const { agent, userId } = await signedInAgent(h.app);
    const v1 = await uploadFile(agent, await buildPolicyPdf(), 'handbook.pdf').expect(201);
    const docId = v1.body.document.id;
    await h.drain();
    await uploadFile(agent, await buildPolicyPdf(POLICY_V2), 'handbook.pdf', docId).expect(201);
    await h.drain();
    expect(await fileCount(userId)).toBe(2);

    const versions = (await agent.get(`/api/documents/${docId}`)).body.document.versions as {
      id: string;
      versionNo: number;
    }[];
    const old = versions.find((v) => v.versionNo === 1)!;
    await agent
      .delete(`/api/documents/${docId}/versions/${old.id}`)
      .set('origin', ORIGIN)
      .expect(200);
    expect(await fileCount(userId)).toBe(1);

    await agent.delete(`/api/documents/${docId}`).set('origin', ORIGIN).expect(204);
    expect(await fileCount(userId)).toBe(0);

    await uploadFile(agent, await buildPolicyPdf(), 'again.pdf').expect(201);
    expect(await fileCount(userId)).toBe(1);
    await agent
      .delete('/api/account')
      .set('origin', ORIGIN)
      .send({ password: 'a-long-test-password' })
      .expect(204);
    expect(await adminQuery('select 1 from stored_files')).toHaveLength(0);
  });
});
