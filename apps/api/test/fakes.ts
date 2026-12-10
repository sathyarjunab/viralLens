import type { Ai, StructuredRequest, TurnRequest, TurnResult } from '../src/ai/openai.js';
import { fakeEmbedding } from '../src/ai/offline.js';
import type { IngestJobData, IngestQueue } from '../src/lib/queue.js';

export { fakeEmbedding };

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
