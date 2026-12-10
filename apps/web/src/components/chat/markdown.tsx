'use client';

import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';

/** Turns verified citation markers like [2] into links the renderer swaps for chips. */
function linkCitations(text: string): string {
  return text.replace(/\[(\d{1,3})\](?!\()/g, '[$1](#cite-$1)');
}

/** Removes citation markers (used for the live draft, whose numbers aren't final yet, and for copying). */
export function stripCitations(text: string): string {
  return text.replace(/\s?\[\d{1,3}(?:\s*,\s*\d{1,3})*\]/g, '');
}

export function Markdown({
  text,
  onCite,
  activeMarker,
  className,
}: {
  text: string;
  /** When given, [n] markers render as clickable citation chips. */
  onCite?: (marker: number) => void;
  activeMarker?: number | null;
  className?: string;
}) {
  const components: Components = {
    a({ href, children }) {
      const cite = href?.match(/^#cite-(\d+)$/);
      if (cite && onCite) {
        const n = Number(cite[1]);
        return (
          <button
            type="button"
            onClick={() => onCite(n)}
            className={cn(
              'mx-0.5 inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-md px-1 align-middle text-[11px] font-semibold transition',
              activeMarker === n
                ? 'bg-accent text-accent-fg'
                : 'bg-accent-soft text-accent hover:bg-accent hover:text-accent-fg',
            )}
            aria-label={`Show source ${n}`}
          >
            {n}
          </button>
        );
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-accent underline"
        >
          {children}
        </a>
      );
    },
    // Images in answers or excerpts could be used to leak data via remote URLs; never load them.
    img: ({ alt }) => <span className="text-muted">[image{alt ? `: ${alt}` : ''}]</span>,
  };
  return (
    <div className={cn('prose-answer text-[15px]', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {onCite ? linkCitations(text) : text}
      </ReactMarkdown>
    </div>
  );
}
