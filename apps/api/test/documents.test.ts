import { existsSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildPolicyPdf, buildVendorDocx, POLICY_V1, POLICY_V2 } from './fixtures/builders.js';
import {
  ORIGIN,
  TEST_STORAGE_DIR,
  adminQuery,
  buildHarness,
  resetDb,
  signedInAgent,
  uploadFile,
} from './helpers.js';

describe('documents: upload and ingestion', () => {
  const h = buildHarness();
  beforeEach(resetDb);

  it('uploads a PDF, processes it in the background and makes it current', async () => {
    const { agent, userId } = await signedInAgent(h.app);
    const res = await uploadFile(agent, await buildPolicyPdf(), 'Employee_Handbook.pdf').expect(
      201,
    );
    expect(res.body.outcome).toBe('created');
    const doc = res.body.document;
    expect(doc.title).toBe('Employee Handbook');
    expect(doc.currentVersion).toBeNull();
    expect(doc.latestVersion.status).toBe('queued');

    await h.drain();

    const after = await agent.get(`/api/documents/${doc.id}`).expect(200);
    const d = after.body.document;
    expect(d.currentVersion).toMatchObject({
      versionNo: 1,
      status: 'ready',
      pageCount: 3,
      isCurrent: true,
    });
    expect(d.overview.suggestedQuestions.length).toBeGreaterThan(0);

    const chunks = await adminQuery<{
      kind: string;
      page_start: number;
      user_id: string;
      has_vec: boolean;
    }>(
      'select kind, page_start, user_id, embedding is not null as has_vec from chunks order by ordinal',
    );
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((c) => c.user_id === userId && c.has_vec)).toBe(true);
    expect(chunks.find((c) => c.kind === 'table')?.page_start).toBe(2);
  });

  it('accepts DOCX and keeps its table', async () => {
    const { agent } = await signedInAgent(h.app);
    await uploadFile(agent, await buildVendorDocx(), 'msa.docx').expect(201);
    await h.drain();
    const [table] = await adminQuery<{ content: string }>(
      `select content from chunks where kind = 'table'`,
    );
    expect(table!.content).toContain('| Hosting | 4,200 | 99.9% |');
  });

  it('rejects files that are not what they claim to be', async () => {
    const { agent } = await signedInAgent(h.app);
    const res = await uploadFile(
      agent,
      Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]),
      'x.pdf',
    ).expect(415);
    expect(res.body.error.code).toBe('unsupported_media_type');
  });

  it('does not duplicate an identical re-upload', async () => {
    const { agent } = await signedInAgent(h.app);
    const pdf = await buildPolicyPdf();
    const first = await uploadFile(agent, pdf, 'a.pdf').expect(201);
    await h.drain();
    const again = await uploadFile(agent, pdf, 'copy-of-a.pdf').expect(200);
    expect(again.body.outcome).toBe('duplicate');
    expect(again.body.document.id).toBe(first.body.document.id);
    expect((await agent.get('/api/documents')).body.documents).toHaveLength(1);
  });

  it('marks unreadable files as failed with a clear reason, and allows retry', async () => {
    const { agent } = await signedInAgent(h.app);
    const corrupt = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(300, 9)]);
    const res = await uploadFile(agent, corrupt, 'broken.pdf').expect(201);
    await h.drain();
    const doc = (await agent.get(`/api/documents/${res.body.document.id}`)).body.document;
    expect(doc.latestVersion.status).toBe('failed');
    expect(doc.latestVersion.error).toMatch(/could not be opened/);

    await agent
      .post(`/api/documents/${doc.id}/versions/${doc.latestVersion.id}/retry`)
      .set('origin', ORIGIN)
      .expect(200);
    expect(h.queue.jobs).toHaveLength(1);
  });
});

describe('documents: versions', () => {
  const h = buildHarness();
  beforeEach(resetDb);

  async function setupV1() {
    const user = await signedInAgent(h.app);
    const res = await uploadFile(
      user.agent,
      await buildPolicyPdf(POLICY_V1),
      'handbook.pdf',
    ).expect(201);
    await h.drain();
    return { ...user, docId: res.body.document.id as string };
  }

  const currentNo = async (agent: Awaited<ReturnType<typeof setupV1>>['agent'], id: string) =>
    (await agent.get(`/api/documents/${id}`)).body.document.currentVersion?.versionNo;

  it('keeps v1 answering until v2 is fully processed, then switches atomically', async () => {
    const { agent, docId } = await setupV1();
    const up = await uploadFile(
      agent,
      await buildPolicyPdf(POLICY_V2),
      'handbook-2025.pdf',
      docId,
    ).expect(201);
    expect(up.body.outcome).toBe('new_version');
    expect(await currentNo(agent, docId)).toBe(1);

    await h.drain();
    expect(await currentNo(agent, docId)).toBe(2);
    const detail = (await agent.get(`/api/documents/${docId}`)).body.document;
    expect(
      detail.versions.map((v: { versionNo: number; isCurrent: boolean }) => [
        v.versionNo,
        v.isCurrent,
      ]),
    ).toEqual([
      [2, true],
      [1, false],
    ]);
  });

  it('a failed new version leaves the previous one current', async () => {
    const { agent, docId } = await setupV1();
    const corrupt = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(300, 9)]);
    await uploadFile(agent, corrupt, 'handbook-bad.pdf', docId).expect(201);
    await h.drain();
    expect(await currentNo(agent, docId)).toBe(1);
  });

  it('an older version finishing late never replaces a newer current one', async () => {
    const { agent } = await signedInAgent(h.app);
    const v1 = await uploadFile(agent, await buildPolicyPdf(POLICY_V1), 'h.pdf').expect(201);
    const docId = v1.body.document.id;
    await uploadFile(agent, await buildPolicyPdf(POLICY_V2), 'h2.pdf', docId).expect(201);
    await h.drain({ reverse: true }); // v2 finishes first, then v1
    expect(await currentNo(agent, docId)).toBe(2);
  });

  it('refuses to delete the current version but deletes superseded ones', async () => {
    const { agent, docId } = await setupV1();
    await uploadFile(agent, await buildPolicyPdf(POLICY_V2), 'h2.pdf', docId);
    await h.drain();
    const detail = (await agent.get(`/api/documents/${docId}`)).body.document;
    const [v2, v1] = detail.versions;

    const blocked = await agent
      .delete(`/api/documents/${docId}/versions/${v2.id}`)
      .set('origin', ORIGIN)
      .expect(409);
    expect(blocked.body.error.code).toBe('current_version');

    const ok = await agent
      .delete(`/api/documents/${docId}/versions/${v1.id}`)
      .set('origin', ORIGIN)
      .expect(200);
    expect(ok.body.document.versions).toHaveLength(1);
    const rows = await adminQuery('select 1 from chunks where version_id = $1', [v1.id]);
    expect(rows).toHaveLength(0);
  });
});

describe('documents: privacy and deletion', () => {
  const h = buildHarness();
  beforeEach(resetDb);

  it("never exposes one user's documents to another", async () => {
    const alice = await signedInAgent(h.app, 'alice@example.com');
    const bob = await signedInAgent(h.app, 'bob@example.com');
    const res = await uploadFile(alice.agent, await buildPolicyPdf(), 'secret.pdf').expect(201);
    await h.drain();
    const id = res.body.document.id;
    const versionId = res.body.document.latestVersion.id;

    expect((await bob.agent.get('/api/documents')).body.documents).toEqual([]);
    await bob.agent.get(`/api/documents/${id}`).expect(404);
    await bob.agent.get(`/api/documents/${id}/file`).expect(404);
    await bob.agent
      .patch(`/api/documents/${id}`)
      .set('origin', ORIGIN)
      .send({ title: 'mine' })
      .expect(404);
    await uploadFile(bob.agent, await buildPolicyPdf(POLICY_V2), 'x.pdf', id).expect(404);
    await bob.agent
      .delete(`/api/documents/${id}/versions/${versionId}`)
      .set('origin', ORIGIN)
      .expect(404);
    await bob.agent.delete(`/api/documents/${id}`).set('origin', ORIGIN).expect(404);

    // Still intact for Alice.
    await alice.agent.get(`/api/documents/${id}`).expect(200);
    await alice.agent
      .get(`/api/documents/${id}/file`)
      .expect(200)
      .expect('content-type', /application\/pdf/);
  });

  it('requires sign-in for every documents route', async () => {
    const { agent } = await signedInAgent(h.app);
    const res = await uploadFile(agent, await buildPolicyPdf(), 'a.pdf');
    const id = res.body.document.id;
    const anon = (await import('supertest')).default(h.app);
    await anon.get('/api/documents').expect(401);
    await anon.get(`/api/documents/${id}`).expect(401);
    await anon.get(`/api/documents/${id}/file`).expect(401);
  });

  it('deleting a document removes every row, vector and the stored file', async () => {
    const { agent, userId } = await signedInAgent(h.app);
    const res = await uploadFile(agent, await buildPolicyPdf(), 'a.pdf').expect(201);
    const id = res.body.document.id;
    await uploadFile(agent, await buildPolicyPdf(POLICY_V2), 'a2.pdf', id).expect(201);
    await h.drain();
    const versionIds = (await agent.get(`/api/documents/${id}`)).body.document.versions.map(
      (v: { id: string }) => v.id,
    );
    for (const vid of versionIds)
      expect(existsSync(path.join(TEST_STORAGE_DIR, 'users', userId, id, vid))).toBe(true);

    await agent.delete(`/api/documents/${id}`).set('origin', ORIGIN).expect(204);

    for (const table of ['documents', 'document_versions', 'chunks']) {
      expect(await adminQuery(`select 1 from ${table} where user_id = $1`, [userId])).toHaveLength(
        0,
      );
    }
    for (const vid of versionIds)
      expect(existsSync(path.join(TEST_STORAGE_DIR, 'users', userId, id, vid))).toBe(false);
    await agent.get(`/api/documents/${id}`).expect(404);
  });

  it('a job for a document deleted mid-processing writes nothing', async () => {
    const { agent, userId } = await signedInAgent(h.app);
    const res = await uploadFile(agent, await buildPolicyPdf(), 'a.pdf').expect(201);
    await agent.delete(`/api/documents/${res.body.document.id}`).set('origin', ORIGIN).expect(204);
    await h.drain();
    expect(await adminQuery('select 1 from chunks where user_id = $1', [userId])).toHaveLength(0);
  });
});
