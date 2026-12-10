/**
 * The answering loop ("hybrid agent").
 *
 *  1. Rewrite a follow-up into a standalone query (cheap model).
 *  2. ALWAYS search once, deterministically.
 *  3. Relevance gate: nothing relevant → "not found" with no LLM call.
 *  4. The model answers from numbered sources; it may call search_documents up to
 *     `maxExtraSearches` more times (multi-part questions, comparisons, other wording).
 *     Every search result joins one source registry with stable numbers.
 *  5. Citations are verified against that registry; an uncited answer becomes "not found".
 *
 * Hand-written on purpose: every step is visible, bounded and testable.
 */
import type { Ai, ResponseInputItem } from '../ai/openai.js';
import { logger } from '../lib/logger.js';
import { verifyCitations } from './citations.js';
import {
  LIST_TOOL,
  REWRITE_INSTRUCTIONS,
  REWRITE_SCHEMA,
  SEARCH_TOOL,
  answerInstructions,
  buildQuestionPrompt,
  formatToolResults,
  type HistoryTurn,
} from './prompts.js';
import { passesRelevanceGate, type RetrievedChunk } from './retrieval.js';

export interface AgentDeps {
  ai: Ai;
  search(query: string, documentIds: string[] | null): Promise<RetrievedChunk[]>;
  listDocuments(): Promise<
    { id: string; title: string; documentType: string | null; summary: string | null }[]
  >;
  minSimilarity: number;
  maxExtraSearches: number;
}

export interface AgentInput {
  userId: string;
  question: string;
  history: HistoryTurn[];
  /** Conversation scope: null = all documents. */
  scope: string[] | null;
  signal?: AbortSignal;
}

export type AgentEvent =
  | { type: 'status'; stage: 'rewriting' | 'searching' | 'answering'; query?: string }
  | { type: 'delta'; text: string };

export interface AgentResult {
  outcome: 'answered' | 'not_found';
  text: string;
  /** Chunks cited, in display order: citations[i] is marker [i+1]. */
  citations: RetrievedChunk[];
  searches: string[];
  closestDocuments: { id: string; title: string }[];
}

export const NOT_FOUND_MESSAGE =
  "I couldn't find this in your documents, so I won't guess. Try rephrasing, or check that the right document is uploaded and selected.";

const MAX_TOOL_ROUNDS_SAFETY = 6;

async function rewriteQuery(deps: AgentDeps, input: AgentInput): Promise<string> {
  if (!input.history.length) return input.question;
  try {
    const recent = input.history
      .slice(-6)
      .map((h) => `${h.role}: ${h.content.slice(0, 600)}`)
      .join('\n');
    const { query } = await deps.ai.structured<{ query: string }>({
      userId: input.userId,
      kind: 'rewrite',
      instructions: REWRITE_INSTRUCTIONS,
      input: `Conversation:\n${recent}\n\nLatest question: ${input.question}`,
      schemaName: 'standalone_query',
      schema: REWRITE_SCHEMA as unknown as Record<string, unknown>,
      maxOutputTokens: 300,
    });
    return query.trim() || input.question;
  } catch (err) {
    logger.warn({ err }, 'query rewrite failed; using the question as-is');
    return input.question;
  }
}

function closestDocuments(results: RetrievedChunk[]): { id: string; title: string }[] {
  const seen = new Map<string, string>();
  for (const r of results) if (!seen.has(r.documentId)) seen.set(r.documentId, r.documentTitle);
  return [...seen].slice(0, 3).map(([id, title]) => ({ id, title }));
}

export async function runAgent(
  deps: AgentDeps,
  input: AgentInput,
  emit: (e: AgentEvent) => void,
): Promise<AgentResult> {
  const searches: string[] = [];

  emit({ type: 'status', stage: input.history.length ? 'rewriting' : 'searching' });
  const query = await rewriteQuery(deps, input);
  searches.push(query);
  emit({ type: 'status', stage: 'searching', query });
  const initial = await deps.search(query, input.scope);

  if (!passesRelevanceGate(initial, deps.minSimilarity)) {
    return {
      outcome: 'not_found',
      text: NOT_FOUND_MESSAGE,
      citations: [],
      searches,
      closestDocuments: closestDocuments(initial),
    };
  }

  // Source registry: stable numbers across every search in this answer.
  const registry = new Map<number, RetrievedChunk>();
  const byChunk = new Map<string, number>();
  const register = (chunks: RetrievedChunk[]) => {
    const added: { n: number; chunk: RetrievedChunk }[] = [];
    for (const chunk of chunks) {
      if (byChunk.has(chunk.chunkId)) continue;
      const n = registry.size + 1;
      registry.set(n, chunk);
      byChunk.set(chunk.chunkId, n);
      added.push({ n, chunk });
    }
    return added;
  };

  const first = register(initial);
  const conversation: ResponseInputItem[] = [
    { role: 'user', content: buildQuestionPrompt(input.question, first, input.history.slice(-6)) },
  ];

  emit({ type: 'status', stage: 'answering' });
  let extraSearches = 0;
  let listed = false;
  let finalText = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS_SAFETY; round++) {
    const toolsAllowed = extraSearches < deps.maxExtraSearches;
    const turn = await deps.ai.answerTurn({
      userId: input.userId,
      instructions: answerInstructions(),
      input: conversation,
      tools: toolsAllowed ? [SEARCH_TOOL, ...(listed ? [] : [LIST_TOOL])] : [],
      onTextDelta: (text) => emit({ type: 'delta', text }),
      signal: input.signal,
    });

    if (!turn.functionCalls.length) {
      finalText = turn.text;
      break;
    }

    conversation.push(...(turn.outputItems as ResponseInputItem[]));
    for (const call of turn.functionCalls) {
      let output: string;
      if (call.name === 'search_documents' && extraSearches < deps.maxExtraSearches) {
        extraSearches++;
        let args: { query?: string; document_ids?: string[] | null } = {};
        try {
          args = JSON.parse(call.arguments);
        } catch {
          /* fall through with empty args */
        }
        const q = (args.query ?? '').trim().slice(0, 300) || query;
        // The model may narrow the scope, never widen it beyond the conversation's documents.
        const ids = args.document_ids?.length
          ? args.document_ids.filter((id) => !input.scope || input.scope.includes(id))
          : input.scope;
        searches.push(q);
        emit({ type: 'status', stage: 'searching', query: q });
        const found = await deps.search(q, ids && ids.length ? ids : input.scope);
        output = formatToolResults(register(found), deps.maxExtraSearches - extraSearches);
        emit({ type: 'status', stage: 'answering' });
      } else if (call.name === 'search_documents') {
        output = formatToolResults([], 0);
      } else if (call.name === 'list_documents' && !listed) {
        listed = true;
        const docs = await deps.listDocuments();
        const visible = input.scope ? docs.filter((d) => input.scope!.includes(d.id)) : docs;
        output = JSON.stringify(
          visible.map((d) => ({
            id: d.id,
            title: d.title,
            type: d.documentType,
            summary: d.summary,
          })),
        );
      } else {
        output = 'This tool is not available.';
      }
      conversation.push({ type: 'function_call_output', call_id: call.callId, output });
    }
  }

  const verified = verifyCitations(finalText, new Set(registry.keys()));
  if (verified.droppedMarkers.length) {
    logger.warn(
      { dropped: verified.droppedMarkers.length },
      'model cited sources that were not retrieved',
    );
  }
  if (verified.notFound) {
    return {
      outcome: 'not_found',
      text: NOT_FOUND_MESSAGE,
      citations: [],
      searches,
      closestDocuments: closestDocuments([...registry.values()]),
    };
  }
  return {
    outcome: 'answered',
    text: verified.text,
    citations: verified.cited.map((n) => registry.get(n)!),
    searches,
    closestDocuments: [],
  };
}
