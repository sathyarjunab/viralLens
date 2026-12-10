'use client';

import type { CitationDto } from '@docchat/shared';
import { ExternalLink, FileText, History, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { Badge } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, pageLabel } from '@/lib/utils';
import { Markdown } from './markdown';

/** The evidence behind an answer: every cited passage, with document, version and page. */
export function SourcePanel({
  citations,
  active,
  onSelect,
  onClose,
}: {
  citations: CitationDto[];
  active: number;
  onSelect: (marker: number) => void;
  onClose: () => void;
}) {
  const refs = useRef(new Map<number, HTMLLIElement>());
  useEffect(() => {
    refs.current.get(active)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active]);

  return (
    <aside
      className="fixed inset-0 z-40 flex flex-col bg-surface sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[28rem] sm:border-l sm:border-border sm:shadow-2xl xl:static xl:z-auto xl:w-[26rem] xl:shadow-none"
      role="complementary"
      aria-label="Sources"
    >
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
        <h2 className="font-semibold">Sources</h2>
        <button
          onClick={onClose}
          className="rounded-md p-1.5 text-muted hover:bg-surface-2"
          aria-label="Close sources"
        >
          <X className="size-4" />
        </button>
      </div>
      <ol className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {citations.map((c) => (
          <li
            key={c.marker}
            ref={(el) => {
              if (el) refs.current.set(c.marker, el);
            }}
            onClick={() => onSelect(c.marker)}
            className={cn(
              'cursor-pointer rounded-xl border p-3 transition',
              c.marker === active
                ? 'border-accent ring-2 ring-accent/20'
                : 'border-border hover:border-muted',
            )}
          >
            <SourceCard citation={c} />
          </li>
        ))}
      </ol>
    </aside>
  );
}

function SourceCard({ citation: c }: { citation: CitationDto }) {
  if (c.deleted) {
    return (
      <div className="flex gap-2.5 text-sm">
        <Marker n={c.marker} />
        <div className="text-muted">
          <p className="flex items-center gap-1.5 font-medium text-fg">
            <Trash2 className="size-3.5" /> Source deleted
          </p>
          <p className="mt-0.5 text-xs">
            The document or version this came from was deleted, along with its text.
          </p>
        </div>
      </div>
    );
  }
  const pages = pageLabel(c.pageStart, c.pageEnd);
  return (
    <div className="flex gap-2.5">
      <Marker n={c.marker} />
      <div className="min-w-0 flex-1">
        <Link
          href={`/app/documents/${c.documentId}`}
          className="flex items-center gap-1.5 text-sm font-medium hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          <FileText className="size-3.5 shrink-0 text-muted" />
          <span className="truncate">{c.documentTitle}</span>
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          {pages && <span>{pages}</span>}
          {c.versionNo !== null && <span>· v{c.versionNo}</span>}
          {!c.isCurrentVersion && (
            <Badge tone="warning">
              <History className="size-3" /> Older version — since replaced
            </Badge>
          )}
        </div>
        {c.headingPath && <p className="mt-1 truncate text-xs text-muted">{c.headingPath}</p>}
        {c.excerpt && (
          <div className="mt-2 max-h-80 overflow-y-auto rounded-lg bg-surface-2 p-3">
            <Markdown text={c.excerpt} className="text-[13px]" />
          </div>
        )}
        {c.documentId && (
          <a
            href={api.fileUrl(c.documentId, c.versionId, c.pageStart)}
            target="_blank"
            rel="noopener"
            onClick={(e) => e.stopPropagation()}
            className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
          >
            <ExternalLink className="size-3" /> Open original
            {c.pageStart ? ` at page ${c.pageStart}` : ''}
          </a>
        )}
      </div>
    </div>
  );
}

function Marker({ n }: { n: number }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent-soft text-[11px] font-semibold text-accent">
      {n}
    </span>
  );
}
