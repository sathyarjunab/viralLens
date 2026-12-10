/**
 * Offline stand-in for the language model, for local development without an API key and for the
 * end-to-end tests in CI. It is deliberately simple and deterministic:
 *  - embeddings: hashed bag of words (texts sharing words are similar)
 *  - answers: the source sentence that best overlaps the question, cited — or NOT_FOUND
 *  - overviews: headings and opening sentences
 * It exercises every real code path around the model (retrieval, gate, citation checks,
 * streaming, persistence). It is not a substitute for answer quality, and the API refuses to
 * start with it in production.
 */
import { createHash } from 'node:crypto';
import { EMBEDDING_DIMENSIONS } from '../db/schema.js';
import type { Ai, StructuredRequest, TurnRequest, TurnResult } from './openai.js';

const STOP = new Set(
  'the a an of to and or in is for on with what how many are does do i my per by be as at it this that from was were which who when where why can will'.split(
    ' ',
  ),
);

const words = (text: string) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w));

/** Deterministic "embedding": hashed bag of words, L2-normalised. */
export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const w of words(text)) {
    const h = createHash('md5').update(w).digest();
    v[h.readUInt16BE(0) % EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

function sentences(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => (line.trim().startsWith('|') ? [line.trim()] : line.split(/(?<=[.!?])\s+/)))
    .map((s) => s.trim())
    .filter((s) => s.length > 3 && !/^\|?\s*-{3,}/.test(s));
}

export class OfflineAi implements Ai {
  async embed(texts: string[]): Promise<number[][]> {
    return texts.map(fakeEmbedding);
  }

  async structured<T>(req: StructuredRequest): Promise<T> {
    if (req.kind === 'rewrite') {
      const latest = /Latest question:\s*([\s\S]*)$/.exec(req.input)?.[1]?.trim() ?? req.input;
      return { query: latest } as T;
    }
    // Overview
    const outline = (/<outline>\n([\s\S]*?)\n?<\/outline>/.exec(req.input)?.[1] ?? '')
      .split('\n')
      .map((l) => l.split(' › ').at(-1)!.trim())
      .filter(Boolean);
    const content = /<content>([\s\S]*?)<\/content>/.exec(req.input)?.[1] ?? '';
    const prose = sentences(content).filter(
      (s) => !s.startsWith('|') && !s.startsWith('#') && s.split(' ').length > 5,
    );
    const topics = [...new Set(outline)].slice(0, 6);
    return {
      summary: prose.slice(0, 2).join(' ') || 'A document.',
      documentType: 'Document',
      keyTopics: topics,
      suggestedQuestions: topics
        .slice(0, 4)
        .map((t) => `What does the document say about ${t.toLowerCase()}?`),
    } as T;
  }

  async transcribePage(): Promise<string | null> {
    return null; // no vision offline: scanned pages are reported as unreadable
  }

  async answerTurn(req: TurnRequest): Promise<TurnResult> {
    const prompt = req.input
      .map((item) => ('content' in item && typeof item.content === 'string' ? item.content : ''))
      .join('\n');
    const question = /Question:\s*([\s\S]*)$/.exec(prompt)?.[1] ?? '';
    const qWords = new Set(words(question));

    let best: { n: string; sentence: string; score: number } | null = null;
    for (const m of prompt.matchAll(/<source id="(\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)) {
      for (const sentence of sentences(m[2]!)) {
        const score = words(sentence).filter((w) => qWords.has(w)).length;
        if (score > (best?.score ?? 0)) best = { n: m[1]!, sentence, score };
      }
    }
    const text =
      best && best.score >= Math.min(2, qWords.size)
        ? `According to your documents: ${best.sentence.replace(/^\|\s*|\s*\|$/g, '').replace(/\s*\|\s*/g, ' — ')} [${best.n}]`
        : 'NOT_FOUND';
    for (const piece of text.match(/.{1,24}/gs) ?? []) {
      if (req.signal?.aborted) throw new Error('aborted');
      req.onTextDelta?.(piece);
      await new Promise((r) => setTimeout(r, 15));
    }
    return { text, functionCalls: [], outputItems: [] };
  }
}
