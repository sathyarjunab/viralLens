'use client';

import type { DocumentDto, DocumentVersionDto, IngestProgress } from '@docchat/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const keys = {
  me: ['me'] as const,
  documents: ['documents'] as const,
  document: (id: string) => ['documents', id] as const,
  conversations: ['conversations'] as const,
  conversation: (id: string) => ['conversations', id] as const,
  limits: ['limits'] as const,
};

export const isInFlight = (v: Pick<DocumentVersionDto, 'status'>) =>
  v.status === 'queued' || v.status === 'processing';

export function useMe() {
  return useQuery({ queryKey: keys.me, queryFn: api.me, staleTime: 5 * 60_000 });
}

/** Documents, polled while anything is still processing so progress updates live. */
export function useDocuments() {
  return useQuery({
    queryKey: keys.documents,
    queryFn: api.documents,
    refetchInterval: (q) => (q.state.data?.some((d) => isInFlight(d.latestVersion)) ? 1500 : false),
  });
}

export function useDocument(id: string) {
  return useQuery({
    queryKey: keys.document(id),
    queryFn: () => api.document(id),
    refetchInterval: (q) => (q.state.data?.versions.some(isInFlight) ? 1500 : false),
  });
}

export function useConversations() {
  return useQuery({ queryKey: keys.conversations, queryFn: api.conversations });
}

export const readyDocuments = (docs: DocumentDto[] | undefined) =>
  (docs ?? []).filter((d) => d.currentVersion !== null);

const STAGE_LABELS: Record<IngestProgress['stage'], string> = {
  queued: 'Waiting to start',
  parsing: 'Reading pages',
  reading_scanned_pages: 'Reading scanned pages and tables',
  chunking: 'Splitting into passages',
  embedding: 'Indexing for search',
  summarizing: 'Writing overview',
  done: 'Finishing',
};

/** Human-readable progress, e.g. "Reading pages · 12 of 180". */
export function progressLabel(v: DocumentVersionDto): string {
  if (v.status === 'queued') return STAGE_LABELS.queued;
  const p = v.progress;
  if (!p) return 'Processing';
  const base = STAGE_LABELS[p.stage] ?? 'Processing';
  return p.total ? `${base} · ${p.current ?? 0} of ${p.total}` : base;
}

/** Rough overall completion (0–1) for the progress bar. */
export function progressFraction(v: DocumentVersionDto): number {
  const p = v.progress;
  if (v.status === 'queued' || !p) return 0.03;
  const within = p.total ? Math.min(1, (p.current ?? 0) / p.total) : 0.5;
  const span: Record<IngestProgress['stage'], [number, number]> = {
    queued: [0, 0.03],
    parsing: [0.03, 0.45],
    reading_scanned_pages: [0.45, 0.6],
    chunking: [0.6, 0.65],
    embedding: [0.65, 0.9],
    summarizing: [0.9, 0.98],
    done: [0.98, 1],
  };
  const [a, b] = span[p.stage] ?? [0, 1];
  return a + (b - a) * within;
}
