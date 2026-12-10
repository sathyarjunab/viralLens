/**
 * Hybrid retrieval over the user's CURRENT document versions only.
 *
 *   vector search (meaning)  ─┐
 *                             ├─ Reciprocal Rank Fusion → top-k
 *   keyword search (exact)   ─┘
 *
 * Keyword search matters for IDs, codes and figures inside tables, which embeddings blur.
 * Both queries join on documents.current_version_id, so superseded versions can never be
 * retrieved, and run inside withUser(), so RLS limits them to the caller's rows.
 */
import { sql } from 'drizzle-orm';
import type { UserTx } from '../db/client.js';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNo: number;
  kind: 'text' | 'table';
  headingPath: string | null;
  content: string;
  pageStart: number | null;
  pageEnd: number | null;
  /** Cosine similarity to the query embedding (0–1), or null if found by keywords only. */
  similarity: number | null;
  /** True if the chunk matched the query's keywords. */
  keywordHit: boolean;
  score: number;
}

export interface SearchOptions {
  userId: string;
  query: string;
  embedding: number[];
  /** Restrict to these documents (null/undefined = all). */
  documentIds?: string[] | null;
  limit?: number;
  /** Candidates taken from each retriever before fusion. */
  candidates?: number;
}

const RRF_K = 60;

export function reciprocalRankFusion(lists: string[][], k = RRF_K): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
  }
  return scores;
}

function vectorLiteral(v: number[]): string {
  return `[${v.join(',')}]`;
}

export async function hybridSearch(tx: UserTx, opts: SearchOptions): Promise<RetrievedChunk[]> {
  const limit = opts.limit ?? 8;
  const candidates = opts.candidates ?? 40;
  const scope = opts.documentIds?.length
    ? sql`and d.id in (${sql.join(
        opts.documentIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
    : sql``;
  const vec = vectorLiteral(opts.embedding);

  // Keep HNSW results complete when rows are filtered out after the index scan (pgvector ≥ 0.8).
  await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`).catch(() => {});

  const vectorRows = await tx.execute<{ id: string; similarity: number }>(sql`
    select c.id, 1 - (c.embedding <=> ${vec}::vector) as similarity
      from chunks c
      join documents d on d.current_version_id = c.version_id
     where c.user_id = ${opts.userId} ${scope}
     order by c.embedding <=> ${vec}::vector
     limit ${candidates}`);

  // OR the query's lexemes (plainto_tsquery ANDs them, which is too strict for questions).
  const keywordRows = await tx.execute<{ id: string }>(sql`
    with q as (
      select nullif(replace(plainto_tsquery('english', ${opts.query})::text, '&', '|'), '')::tsquery as q
    )
    select c.id
      from chunks c
      join documents d on d.current_version_id = c.version_id, q
     where c.user_id = ${opts.userId} ${scope}
       and q.q is not null and c.tsv @@ q.q
     order by ts_rank_cd(c.tsv, q.q, 32) desc
     limit ${candidates}`);

  const similarity = new Map(vectorRows.rows.map((r) => [r.id, Number(r.similarity)]));
  const keywordIds = keywordRows.rows.map((r) => r.id);
  const keywordSet = new Set(keywordIds);
  const fused = reciprocalRankFusion([vectorRows.rows.map((r) => r.id), keywordIds]);
  const top = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  if (!top.length) return [];

  const details = await tx.execute<{
    id: string;
    document_id: string;
    title: string;
    version_id: string;
    version_no: number;
    kind: 'text' | 'table';
    heading_path: string | null;
    content: string;
    page_start: number | null;
    page_end: number | null;
  }>(sql`
    select c.id, c.document_id, d.title, c.version_id, v.version_no, c.kind, c.heading_path,
           c.content, c.page_start, c.page_end
      from chunks c
      join documents d on d.id = c.document_id
      join document_versions v on v.id = c.version_id
     where c.id in (${sql.join(
       top.map(([id]) => sql`${id}::uuid`),
       sql`, `,
     )})`);
  const byId = new Map(details.rows.map((r) => [r.id, r]));

  return top
    .map(([id, score]): RetrievedChunk | null => {
      const r = byId.get(id);
      if (!r) return null;
      return {
        chunkId: r.id,
        documentId: r.document_id,
        documentTitle: r.title,
        versionId: r.version_id,
        versionNo: r.version_no,
        kind: r.kind,
        headingPath: r.heading_path,
        content: r.content,
        pageStart: r.page_start,
        pageEnd: r.page_end,
        similarity: similarity.get(id) ?? null,
        keywordHit: keywordSet.has(id),
        score,
      };
    })
    .filter((c): c is RetrievedChunk => c !== null);
}

/**
 * The relevance gate: decides whether retrieval found anything worth giving to the model.
 * If not, we answer "not found" without an LLM call — the cheapest, safest refusal.
 */
export function passesRelevanceGate(results: RetrievedChunk[], minSimilarity: number): boolean {
  if (!results.length) return false;
  const best = Math.max(...results.map((r) => r.similarity ?? 0));
  if (best >= minSimilarity) return true;
  // Strong lexical evidence (e.g. an exact clause number or product code) can carry a weak vector match.
  return results.filter((r) => r.keywordHit).length >= 2 && best >= minSimilarity * 0.75;
}
