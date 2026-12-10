import { NOT_FOUND_TOKEN } from './prompts.js';

export interface VerifiedAnswer {
  /** Answer text with citation markers renumbered 1..k in order of first use. */
  text: string;
  /** Registry numbers actually cited, in display order (index i ↔ marker i+1). */
  cited: number[];
  notFound: boolean;
  /** Markers the model produced that pointed at no retrieved source. */
  droppedMarkers: number[];
}

const MARKER_GROUP = /(\s*\[\s*\d+(?:\s*[,;]\s*\d+)*\s*\])+/g;

/**
 * Server-side citation verification.
 *  - Markers must reference a source that was actually retrieved in this turn; others are removed.
 *  - Markers are renumbered so the UI shows [1], [2], ... in reading order.
 *  - An answer with no valid citation at all is not trusted: it becomes "not found".
 */
export function verifyCitations(raw: string, validNumbers: Set<number>): VerifiedAnswer {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.toUpperCase().startsWith(NOT_FOUND_TOKEN) ||
    trimmed === `${NOT_FOUND_TOKEN}.`
  ) {
    return { text: '', cited: [], notFound: true, droppedMarkers: [] };
  }

  const order: number[] = [];
  const dropped = new Set<number>();
  const text = trimmed.replace(MARKER_GROUP, (group) => {
    const nums = [...group.matchAll(/\d+/g)].map((m) => Number(m[0]));
    const kept: number[] = [];
    for (const n of nums) {
      if (!validNumbers.has(n)) {
        dropped.add(n);
        continue;
      }
      if (!order.includes(n)) order.push(n);
      const display = order.indexOf(n) + 1;
      if (!kept.includes(display)) kept.push(display);
    }
    // Keep the space before a surviving marker; drop it along with a fully-invalid group.
    const leading = /^\s*/.exec(group)![0];
    return kept.length ? leading + kept.map((d) => `[${d}]`).join('') : '';
  });

  // The model sometimes appends NOT_FOUND after a partial attempt; treat as not found only if uncited.
  const cleaned = text
    .replace(new RegExp(`\\b${NOT_FOUND_TOKEN}\\b`, 'g'), '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  if (!order.length) return { text: '', cited: [], notFound: true, droppedMarkers: [...dropped] };
  return { text: cleaned, cited: order, notFound: false, droppedMarkers: [...dropped] };
}
