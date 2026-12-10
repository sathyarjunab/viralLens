import { createHash } from 'node:crypto';
import type { Ai, StructuredRequest, TurnRequest, TurnResult } from '../src/ai/openai.js';
import { EMBEDDING_DIMENSIONS } from '../src/db/schema.js';
import type { IngestJobData, IngestQueue } from '../src/lib/queue.js';

const STOP = new Set([
  'the',
  'a',
  'an',
  'of',
  'to',
  'and',
  'or',
  'in',
  'is',
  'for',
  'on',
  'with',
  'what',
  'how',
  'many',
  'are',
  'does',
  'do',
  'i',
  'my',
  'per',
]);

/**
 * Deterministic "embedding": hashed bag of words, L2-normalised. Texts sharing words get high
 * cosine similarity, which is enough to test retrieval plumbing without calling OpenAI.
 */
export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const w of words) {
    if (STOP.has(w)) continue;
    const h = createHash('md5').update(w).digest();
    v[h.readUInt16BE(0) % EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

export class FakeAi implements Ai {
  embedCalls = 0;
  turns: TurnRequest[] = [];
  /** Scripted model turns for agent tests; each call shifts one. */
  script: ((req: TurnRequest) => TurnResult)[] = [];
  structuredImpl: (req: StructuredRequest) => unknown = () => ({
    summary: 'A test document.',
    documentType: 'Policy',
    keyTopics: ['Leave'],
    suggestedQuestions: ['How many days of annual leave do I get?'],
  });

  async embed(texts: string[]): Promise<number[][]> {
    this.embedCalls++;
    return texts.map(fakeEmbedding);
  }

  async structured<T>(req: StructuredRequest): Promise<T> {
    return this.structuredImpl(req) as T;
  }

  async transcribePage(): Promise<string | null> {
    return null;
  }

  async answerTurn(req: TurnRequest): Promise<TurnResult> {
    this.turns.push(req);
    const next = this.script.shift();
    if (!next) throw new Error('FakeAi: no scripted turn left');
    const result = next(req);
    if (result.text) req.onTextDelta?.(result.text);
    return result;
  }
}

/** Collects jobs; tests decide when they run (to observe in-between states). */
export class ManualQueue implements IngestQueue {
  jobs: IngestJobData[] = [];
  async enqueue(data: IngestJobData): Promise<void> {
    this.jobs.push(data);
  }
  take(): IngestJobData[] {
    const jobs = this.jobs;
    this.jobs = [];
    return jobs;
  }
}
