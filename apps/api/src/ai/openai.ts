import OpenAI from 'openai';
import type {
  FunctionTool,
  ResponseInputItem,
  ResponseOutputItem,
  ResponseStreamEvent,
} from 'openai/resources/responses/responses';
import { env } from '../lib/env.js';
import { ServiceUnavailableError } from '../lib/errors.js';
import { truncateToTokens } from '../ingest/tokens.js';
import type { UsageRecord, UsageTracker } from './usage.js';

export type { FunctionTool, ResponseInputItem, ResponseOutputItem };

export interface FunctionCall {
  callId: string;
  name: string;
  arguments: string;
}

export interface TurnResult {
  text: string;
  functionCalls: FunctionCall[];
  /** Items to append to the next turn's input (reasoning + calls), since nothing is stored server-side. */
  outputItems: ResponseOutputItem[];
}

export interface TurnRequest {
  userId: string;
  instructions: string;
  input: ResponseInputItem[];
  tools?: FunctionTool[];
  maxOutputTokens?: number;
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export interface StructuredRequest {
  userId: string | null;
  kind: UsageRecord['kind'];
  instructions: string;
  input: string;
  schemaName: string;
  schema: Record<string, unknown>;
  maxOutputTokens?: number;
}

/** Everything the app needs from a language model provider. Tests use a fake. */
export interface Ai {
  embed(texts: string[], userId: string | null): Promise<number[][]>;
  structured<T>(req: StructuredRequest): Promise<T>;
  transcribePage(
    png: Buffer,
    mode: 'scanned' | 'table',
    userId: string | null,
  ): Promise<string | null>;
  answerTurn(req: TurnRequest): Promise<TurnResult>;
}

const EMBED_BATCH = 96;
const EMBED_MAX_TOKENS = 8000;

const TRANSCRIBE_PROMPT: Record<'scanned' | 'table', string> = {
  scanned:
    'Transcribe this scanned document page into GitHub-flavoured Markdown. Reproduce every word and number ' +
    'exactly as printed — never summarise, guess, translate or correct. Use # headings for headings and ' +
    'Markdown tables (with a header row) for tables. Omit page numbers and running headers/footers. ' +
    'If a part is illegible write [illegible]. If the page has no text, output nothing.',
  table:
    'Transcribe this document page into GitHub-flavoured Markdown, paying special attention to tables: ' +
    'output each table as a Markdown table with its header row, one row per table row, merged cells repeated. ' +
    'Reproduce every word and number exactly as printed — never summarise, compute, guess or correct. ' +
    'Keep the surrounding text as paragraphs and headings. Omit page numbers and running headers/footers.',
};

export class OpenAiClient implements Ai {
  private readonly client: OpenAI | null;

  constructor(private readonly usage: UsageTracker) {
    this.client = env.OPENAI_API_KEY
      ? new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 3, timeout: 120_000 })
      : null;
  }

  private get api(): OpenAI {
    if (!this.client)
      throw new ServiceUnavailableError('The AI service is not configured (OPENAI_API_KEY).');
    return this.client;
  }

  async embed(texts: string[], userId: string | null): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts
        .slice(i, i + EMBED_BATCH)
        .map((t) => truncateToTokens(t, EMBED_MAX_TOKENS));
      const res = await this.api.embeddings.create({
        model: env.OPENAI_EMBEDDING_MODEL,
        input: batch,
      });
      const sorted = [...res.data].sort((a, b) => a.index - b.index);
      out.push(...sorted.map((d) => d.embedding));
      await this.usage.record({
        userId,
        kind: 'embedding',
        model: env.OPENAI_EMBEDDING_MODEL,
        inputTokens: res.usage.prompt_tokens,
        outputTokens: 0,
      });
    }
    return out;
  }

  async structured<T>(req: StructuredRequest): Promise<T> {
    const res = await this.api.responses.create({
      model: env.OPENAI_FAST_MODEL,
      store: false,
      instructions: req.instructions,
      input: req.input,
      reasoning: { effort: 'low' },
      max_output_tokens: req.maxOutputTokens ?? 2000,
      text: {
        format: { type: 'json_schema', name: req.schemaName, schema: req.schema, strict: true },
      },
    });
    await this.record(req.userId, req.kind, env.OPENAI_FAST_MODEL, res.usage);
    return JSON.parse(res.output_text) as T;
  }

  async transcribePage(
    png: Buffer,
    mode: 'scanned' | 'table',
    userId: string | null,
  ): Promise<string | null> {
    const res = await this.api.responses.create({
      model: env.OPENAI_FAST_MODEL,
      store: false,
      reasoning: { effort: 'low' },
      max_output_tokens: 6000,
      input: [
        {
          role: 'user',
          content: [
            { type: 'input_text', text: TRANSCRIBE_PROMPT[mode] },
            {
              type: 'input_image',
              image_url: `data:image/png;base64,${png.toString('base64')}`,
              detail: 'high',
            },
          ],
        },
      ],
    });
    await this.record(userId, 'vision', env.OPENAI_FAST_MODEL, res.usage);
    const text = res.output_text?.trim();
    return text ? text.replace(/^```(?:markdown)?\n?|\n?```$/g, '') : null;
  }

  async answerTurn(req: TurnRequest): Promise<TurnResult> {
    const stream = await this.api.responses.create(
      {
        model: env.OPENAI_CHAT_MODEL,
        store: false,
        stream: true,
        instructions: req.instructions,
        input: req.input,
        tools: req.tools ?? [],
        parallel_tool_calls: true,
        reasoning: { effort: 'low' },
        include: ['reasoning.encrypted_content'],
        max_output_tokens: req.maxOutputTokens ?? 4000,
      },
      { signal: req.signal },
    );

    let text = '';
    let final: Extract<ResponseStreamEvent, { type: 'response.completed' }>['response'] | null =
      null;
    for await (const event of stream) {
      if (event.type === 'response.output_text.delta') {
        text += event.delta;
        req.onTextDelta?.(event.delta);
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
        final = event.response;
      } else if (event.type === 'response.failed') {
        throw new Error(`model response failed: ${event.response.error?.code ?? 'unknown'}`);
      }
    }
    if (!final) throw new Error('model stream ended without a final response');
    await this.record(req.userId, 'answer', env.OPENAI_CHAT_MODEL, final.usage);

    const functionCalls: FunctionCall[] = [];
    for (const item of final.output) {
      if (item.type === 'function_call') {
        functionCalls.push({ callId: item.call_id, name: item.name, arguments: item.arguments });
      }
    }
    return { text, functionCalls, outputItems: final.output };
  }

  private async record(
    userId: string | null,
    kind: UsageRecord['kind'],
    model: string,
    usage: { input_tokens: number; output_tokens: number } | null | undefined,
  ) {
    if (!usage) return;
    await this.usage.record({
      userId,
      kind,
      model,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
    });
  }
}
