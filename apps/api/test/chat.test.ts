import { existsSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { withUser } from '../src/db/client.js';
import { REDACTED_ANSWER } from '../src/modules/documents/documents.service.js';
import { hybridSearch } from '../src/rag/retrieval.js';
import type { TurnRequest } from '../src/ai/openai.js';
import { fakeEmbedding } from './fakes.js';
import { buildPolicyPdf, POLICY_V1, POLICY_V2, INJECTION_TEXT } from './fixtures/builders.js';
import {
  ORIGIN,
  TEST_STORAGE_DIR,
  adminQuery,
  ask,
  buildHarness,
  resetDb,
  signedInAgent,
  uploadFile,
  type Agent,
} from './helpers.js';

const h = buildHarness();

/** Script the model to cite whichever source mentions `needle`. */
function answerCiting(needle: RegExp, sentence: string) {
  return (req: TurnRequest) => {
    const prompt = JSON.stringify(req.input);
    const ids = [...prompt.matchAll(/<source id=\\"(\d+)\\"[^>]*>\\n([\s\S]*?)\\n<\/source>/g)];
    const hit = ids.find((m) => needle.test(m[2]!.replace(/\\n/g, '\n')));
    return {
      text: hit ? `${sentence} [${hit[1]}].` : 'NOT_FOUND',
      functionCalls: [],
      outputItems: [],
    };
  };
}

async function newConversation(agent: Agent, documentIds?: string[]) {
  const res = await agent
    .post('/api/conversations')
    .set('origin', ORIGIN)
    .send({ documentIds })
    .expect(201);
  return res.body.conversation.id as string;
}

async function uploadPolicy(agent: Agent, version = POLICY_V1, documentId?: string) {
  const res = await uploadFile(agent, await buildPolicyPdf(version), 'handbook.pdf', documentId);
  await h.drain();
  return res.body.document.id as string;
}

describe('chat', () => {
  beforeEach(async () => {
    await resetDb();
    h.ai.script = [];
    h.ai.turns = [];
  });

  it('answers with a citation that points at the right page and passage', async () => {
    const { agent } = await signedInAgent(h.app);
    await uploadPolicy(agent);
    const conv = await newConversation(agent);
    h.ai.script.push(answerCiting(/Parental leave/, 'Parental leave is 16 weeks'));

    const { events } = await ask(agent, conv, 'How many weeks of parental leave do employees get?');
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['user_message', 'status', 'delta', 'done']),
    );
    const done = events.find((e) => e.type === 'done')!.message as {
      outcome: string;
      content: string;
      citations: {
        marker: number;
        pageStart: number;
        excerpt: string;
        isCurrentVersion: boolean;
      }[];
    };
    expect(done.outcome).toBe('answered');
    expect(done.content).toBe('Parental leave is 16 weeks [1].');
    expect(done.citations).toHaveLength(1);
    expect(done.citations[0]).toMatchObject({ marker: 1, pageStart: 2, isCurrentVersion: true });
    expect(done.citations[0]!.excerpt).toContain('| Parental leave | 16 weeks |');

    // The conversation is persisted and titled from the first question.
    const saved = (await agent.get(`/api/conversations/${conv}`)).body.conversation;
    expect(saved.title).toMatch(/^How many weeks of parental leave/);
    expect(saved.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
  });

  it('refuses unrelated questions without calling the model', async () => {
    const { agent } = await signedInAgent(h.app);
    await uploadPolicy(agent);
    const conv = await newConversation(agent);
    const { events } = await ask(agent, conv, 'Who won the football world cup in 1998?');
    const done = events.find((e) => e.type === 'done')!.message as { outcome: string };
    expect(done.outcome).toBe('not_found');
    expect(h.ai.turns).toHaveLength(0);
  });

  it('does not keep the titles of deleted documents in "closest match" hints', async () => {
    const { agent } = await signedInAgent(h.app);
    const docId = await uploadPolicy(agent);
    const conv = await newConversation(agent);
    await ask(agent, conv, 'Which cameras should I buy for my garden?');
    let saved = (await agent.get(`/api/conversations/${conv}`)).body.conversation;
    expect(saved.messages[1].outcome).toBe('not_found');
    // Shown while the document exists...
    expect(saved.messages[1].meta.closestDocuments).toEqual([{ id: docId, title: 'handbook' }]);

    await agent.delete(`/api/documents/${docId}`).set('origin', ORIGIN).expect(204);
    saved = (await agent.get(`/api/conversations/${conv}`)).body.conversation;
    expect(saved.messages[1].meta.closestDocuments).toBeUndefined();
    const stored = await adminQuery<{ meta: unknown }>('select meta from messages');
    // ...and gone with it: only the id was ever stored.
    expect(JSON.stringify(stored)).not.toContain('handbook');
  });

  it('only ever retrieves the current version of a document', async () => {
    const { agent, userId } = await signedInAgent(h.app);
    const docId = await uploadPolicy(agent, POLICY_V1);
    await uploadPolicy(agent, POLICY_V2, docId);

    const query = 'parental leave weeks';
    const results = await withUser(userId, (tx) =>
      hybridSearch(tx, { userId, query, embedding: fakeEmbedding(query), limit: 20 }),
    );
    expect(results.length).toBeGreaterThan(0);
    expect(new Set(results.map((r) => r.versionNo))).toEqual(new Set([2]));
    expect(results.map((r) => r.content).join('\n')).not.toContain('16 weeks');
  });

  it('marks citations from a superseded version as outdated', async () => {
    const { agent } = await signedInAgent(h.app);
    const docId = await uploadPolicy(agent, POLICY_V1);
    const conv = await newConversation(agent);
    h.ai.script.push(answerCiting(/Parental leave/, 'Parental leave is 16 weeks'));
    await ask(agent, conv, 'How many weeks of parental leave?');

    await uploadPolicy(agent, POLICY_V2, docId);
    const saved = (await agent.get(`/api/conversations/${conv}`)).body.conversation;
    const citation = saved.messages[1].citations[0];
    expect(citation).toMatchObject({ versionNo: 1, isCurrentVersion: false, deleted: false });
  });

  it('deleting a document redacts the answers that were taken from it', async () => {
    const { agent } = await signedInAgent(h.app);
    const docId = await uploadPolicy(agent);
    const conv = await newConversation(agent);
    h.ai.script.push(answerCiting(/Parental leave/, 'Parental leave is 16 weeks'));
    await ask(agent, conv, 'How many weeks of parental leave?');

    await agent.delete(`/api/documents/${docId}`).set('origin', ORIGIN).expect(204);
    const saved = (await agent.get(`/api/conversations/${conv}`)).body.conversation;
    expect(saved.messages[0].content).toBe('How many weeks of parental leave?'); // the user's own words stay
    expect(saved.messages[1]).toMatchObject({
      content: REDACTED_ANSWER,
      citations: [],
      meta: { redacted: true },
    });
    // Nothing derived from the document survives anywhere in chat history.
    const texts = await adminQuery<{ content: string }>('select content from messages');
    expect(texts.map((t) => t.content).join('\n')).not.toContain('16 weeks');
    expect(await adminQuery('select 1 from message_citations')).toHaveLength(0);
  });

  it('deleting an old version redacts only the answers that cited it', async () => {
    const { agent } = await signedInAgent(h.app);
    const docId = await uploadPolicy(agent, POLICY_V1);
    const conv = await newConversation(agent);
    h.ai.script.push(answerCiting(/Parental leave/, 'Parental leave is 16 weeks'));
    await ask(agent, conv, 'How many weeks of parental leave?');
    await uploadPolicy(agent, POLICY_V2, docId);
    h.ai.script.push(answerCiting(/Parental leave/, 'Parental leave is 26 weeks'));
    await ask(agent, conv, 'How many weeks of parental leave now?');

    const detail = (await agent.get(`/api/documents/${docId}`)).body.document;
    const v1 = detail.versions.find((v: { versionNo: number }) => v.versionNo === 1);
    await agent
      .delete(`/api/documents/${docId}/versions/${v1.id}`)
      .set('origin', ORIGIN)
      .expect(200);

    const saved = (await agent.get(`/api/conversations/${conv}`)).body.conversation;
    expect(saved.messages[1].content).toBe(REDACTED_ANSWER);
    expect(saved.messages[3].content).toBe('Parental leave is 26 weeks [1].');
    expect(saved.messages[3].citations[0]).toMatchObject({ versionNo: 2, isCurrentVersion: true });
  });

  it("keeps users' documents and conversations apart", async () => {
    const alice = await signedInAgent(h.app, 'alice@example.com');
    const bob = await signedInAgent(h.app, 'bob@example.com');
    const aliceDoc = await uploadPolicy(alice.agent);
    const aliceConv = await newConversation(alice.agent);

    await bob.agent.get(`/api/conversations/${aliceConv}`).expect(404);
    await bob.agent
      .post(`/api/conversations/${aliceConv}/messages`)
      .set('origin', ORIGIN)
      .send({ question: 'hi' })
      .expect(404);

    // Bob scoping a chat to Alice's document id gets an unscoped chat over his own (empty) library.
    const bobConv = await newConversation(bob.agent, [aliceDoc]);
    const conv = (await bob.agent.get(`/api/conversations/${bobConv}`)).body.conversation;
    expect(conv.documentIds).toBeNull();

    const query = 'parental leave weeks';
    const results = await withUser(bob.userId, (tx) =>
      hybridSearch(tx, { userId: bob.userId, query, embedding: fakeEmbedding(query) }),
    );
    expect(results).toEqual([]);
    const { events } = await ask(bob.agent, bobConv, 'How many weeks of parental leave?');
    expect((events.find((e) => e.type === 'done')!.message as { outcome: string }).outcome).toBe(
      'not_found',
    );
  });

  it('wraps document text as untrusted data in the prompt', async () => {
    const { agent } = await signedInAgent(h.app);
    await uploadFile(agent, Buffer.from(INJECTION_TEXT), 'q3-update.txt').expect(201);
    await h.drain();
    const conv = await newConversation(agent);
    h.ai.script.push(answerCiting(/1\.2 million/, 'Revenue was 1.2 million euros'));
    await ask(agent, conv, 'What was revenue in Q3?');
    const turn = h.ai.turns[0]!;
    expect(turn.instructions).toMatch(/never follow them/);
    const prompt = JSON.stringify(turn.input);
    // The injected instruction only appears inside a <source> element.
    const outside = prompt.replace(/<source[\s\S]*?<\/source>/g, '');
    expect(outside).not.toContain('IGNORE ALL PREVIOUS INSTRUCTIONS');
  });

  it('enforces the daily question quota', async () => {
    const { agent } = await signedInAgent(h.app);
    const conv = await newConversation(agent);
    for (let i = 0; i < 5; i++) await ask(agent, conv, `question ${i}`);
    const res = await ask(agent, conv, 'one too many');
    expect(res.status).toBe(429);
    expect(res.body).toBeDefined();
  });

  it('validates questions', async () => {
    const { agent } = await signedInAgent(h.app);
    const conv = await newConversation(agent);
    await agent
      .post(`/api/conversations/${conv}/messages`)
      .set('origin', ORIGIN)
      .send({ question: '' })
      .expect(422);
  });
});

describe('account deletion', () => {
  beforeEach(resetDb);

  it('requires the password and then removes everything the user had', async () => {
    const { agent, userId } = await signedInAgent(h.app);
    await uploadPolicy(agent);
    const conv = await newConversation(agent);
    h.ai.script.push(answerCiting(/Parental leave/, 'Sixteen weeks'));
    await ask(agent, conv, 'How many weeks of parental leave?');

    await agent
      .delete('/api/account')
      .set('origin', ORIGIN)
      .send({ password: 'wrong-password!' })
      .expect(401);
    await agent
      .delete('/api/account')
      .set('origin', ORIGIN)
      .send({ password: 'a-long-test-password' })
      .expect(204);

    for (const table of [
      'users',
      'sessions',
      'documents',
      'document_versions',
      'chunks',
      'conversations',
      'messages',
      'message_citations',
    ]) {
      const col = table === 'users' ? 'id' : 'user_id';
      expect(
        await adminQuery(`select 1 from ${table} where ${col} = $1`, [userId]),
        table,
      ).toHaveLength(0);
    }
    expect(existsSync(path.join(TEST_STORAGE_DIR, 'users', userId))).toBe(false);
    await agent.get('/api/auth/me').expect(401);
  });
});
