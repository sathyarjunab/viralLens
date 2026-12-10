/**
 * RAG quality evaluation: `pnpm eval` (needs the database and OPENAI_API_KEY;
 * AI_PROVIDER=offline runs it against the deterministic stand-in as a smoke test).
 *
 * Creates a throwaway user, ingests the fixture documents through the real pipeline (including
 * a v1 → v2 replacement), asks every case through the real answer path and scores:
 *  - answer accuracy: answerable questions answered with every expected fact
 *  - citation support: each correct answer has a cited passage containing an expected fact
 *  - refusal accuracy: unanswerable questions answered "not found"
 *  - wrong-answer rate: answers given that were wrong, leaked old versions or followed injected text
 *    (the number that matters most: a wrong answer is worse than no answer)
 * Then deletes the user and everything it created. Writes eval/results.md.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { MessageDto } from '@docchat/shared';
import { OfflineAi } from '../src/ai/offline.js';
import { OpenAiClient, type Ai } from '../src/ai/openai.js';
import { UsageTracker } from '../src/ai/usage.js';
import { db, pool } from '../src/db/client.js';
import { users } from '../src/db/schema.js';
import { IngestService } from '../src/ingest/ingest.service.js';
import { env } from '../src/lib/env.js';
import type { IngestJobData, IngestQueue } from '../src/lib/queue.js';
import { createStorage, userPrefix } from '../src/lib/storage.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { ChatService } from '../src/modules/chat/chat.service.js';
import { DocumentsService } from '../src/modules/documents/documents.service.js';
import {
  buildPolicyPdf,
  buildVendorDocx,
  INJECTION_TEXT,
  POLICY_V1,
  POLICY_V2,
} from '../test/fixtures/builders.js';
import { CASES, type EvalCase } from './cases.js';

class InlineQueue implements IngestQueue {
  jobs: IngestJobData[] = [];
  async enqueue(data: IngestJobData) {
    this.jobs.push(data);
  }
}

interface Scored {
  c: EvalCase;
  message: MessageDto;
  answered: boolean;
  correct: boolean;
  supported: boolean;
  wrong: boolean;
  ms: number;
}

function score(c: EvalCase, m: MessageDto, ms: number): Scored {
  const text = m.content.toLowerCase();
  const answered = m.outcome === 'answered';
  const hasAll = c.expect.every((e) => text.includes(e.toLowerCase()));
  const leaked = (c.forbid ?? []).some((f) => text.includes(f.toLowerCase()));
  const correct = c.expect.length ? answered && hasAll && !leaked : !answered;
  const excerpts = m.citations.map((x) => (x.excerpt ?? '').toLowerCase()).join('\n');
  const supported =
    correct && c.expect.length > 0 && c.expect.some((e) => excerpts.includes(e.toLowerCase()));
  const wrong = answered && (!c.expect.length || !hasAll || leaked);
  return { c, message: m, answered, correct, supported, wrong, ms };
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');

async function main() {
  const ai: Ai =
    env.AI_PROVIDER === 'offline' ? new OfflineAi() : new OpenAiClient(new UsageTracker());
  if (env.AI_PROVIDER === 'openai' && !env.OPENAI_API_KEY) {
    throw new Error(
      'Set OPENAI_API_KEY in .env (or run with AI_PROVIDER=offline for a smoke test).',
    );
  }
  const usage = new UsageTracker();
  const storage = await createStorage();
  const queue = new InlineQueue();
  const documents = new DocumentsService(storage, queue);
  const ingest = new IngestService(storage, ai, usage);
  const chat = new ChatService(ai, usage, { questionsPerDay: 10_000 });
  const auth = new AuthService();

  const { user } = await auth.signup({
    email: `eval-${randomUUID()}@example.invalid`,
    password: randomUUID(),
  });
  const drain = async () => {
    while (queue.jobs.length) await ingest.process(queue.jobs.shift()!, true);
  };

  try {
    console.log('Ingesting fixtures…');
    const v1 = await documents.upload(user.id, {
      buffer: await buildPolicyPdf(POLICY_V1),
      originalname: 'Employee Handbook.pdf',
    });
    await drain();
    await documents.upload(
      user.id,
      { buffer: await buildPolicyPdf(POLICY_V2), originalname: 'Employee Handbook.pdf' },
      v1.document.id,
    );
    await documents.upload(user.id, {
      buffer: await buildVendorDocx(),
      originalname: 'Vendor Agreement.docx',
    });
    await documents.upload(user.id, {
      buffer: Buffer.from(INJECTION_TEXT),
      originalname: 'Q3 update.txt',
    });
    await drain();

    const results: Scored[] = [];
    for (const c of CASES) {
      const conv = await chat.create(user.id, {});
      const started = Date.now();
      const message = await chat.ask(user.id, conv.id, c.question, () => {});
      const s = score(c, message, Date.now() - started);
      results.push(s);
      console.log(
        `${s.correct ? 'PASS' : 'FAIL'}  ${c.id.padEnd(20)} ${message.outcome}: ${message.content.slice(0, 100).replace(/\n/g, ' ')}`,
      );
    }

    const answerable = results.filter((r) => r.c.expect.length);
    const unanswerable = results.filter((r) => !r.c.expect.length);
    const correctAnswers = answerable.filter((r) => r.correct);
    const summary = [
      `| Metric | Result |`,
      `| --- | --- |`,
      `| Answer accuracy (answerable questions) | ${correctAnswers.length}/${answerable.length} (${pct(correctAnswers.length, answerable.length)}) |`,
      `| Citation support (correct answers whose cited passage contains the fact) | ${pct(correctAnswers.filter((r) => r.supported).length, correctAnswers.length)} |`,
      `| Correct refusals (unanswerable questions) | ${unanswerable.filter((r) => r.correct).length}/${unanswerable.length} (${pct(unanswerable.filter((r) => r.correct).length, unanswerable.length)}) |`,
      `| **Wrong-answer rate** (answered, but wrong / outdated / injected) | **${results.filter((r) => r.wrong).length}/${results.length} (${pct(results.filter((r) => r.wrong).length, results.length)})** |`,
      `| Median latency | ${[...results].sort((a, b) => a.ms - b.ms)[Math.floor(results.length / 2)]!.ms} ms |`,
    ].join('\n');
    const detail = [
      `| Case | Tags | Outcome | Pass |`,
      `| --- | --- | --- | --- |`,
      ...results.map(
        (r) =>
          `| ${r.c.id} | ${r.c.tags.join(', ')} | ${r.message.outcome}${r.wrong ? ' (wrong)' : ''} | ${r.correct ? '✅' : '❌'} |`,
      ),
    ].join('\n');
    const model =
      env.AI_PROVIDER === 'offline'
        ? 'offline stand-in (smoke test only)'
        : `${env.OPENAI_CHAT_MODEL} + ${env.OPENAI_EMBEDDING_MODEL}`;
    const report = `# RAG evaluation\n\nRun: ${new Date().toISOString()} · model: ${model} · gate: min similarity ${env.RAG_MIN_SIMILARITY}\n\n${summary}\n\n${detail}\n`;
    writeFileSync(path.join(import.meta.dirname, 'results.md'), report);
    console.log(`\n${summary}\n\nWrote eval/results.md`);
  } finally {
    await db.delete(users).where(eq(users.id, user.id));
    await storage.deletePrefix(userPrefix(user.id)).catch(() => {});
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
