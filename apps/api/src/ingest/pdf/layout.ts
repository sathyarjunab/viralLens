/**
 * Layout reconstruction for PDF text.
 *
 * PDFs store positioned glyph runs, not paragraphs or tables. We rebuild structure from geometry:
 *   runs → lines (same baseline) → segments (split on wide horizontal gaps)
 *   consecutive multi-segment lines with aligned columns → tables (Markdown-ready rows)
 *   two wide columns of long text → multi-column prose (read left column, then right)
 *   larger-than-body font → headings; the rest → paragraphs (de-hyphenated)
 *
 * Everything here is pure and synchronous so it can be unit tested without real PDFs.
 */
import type { Block } from '../types.js';

export interface PositionedText {
  str: string;
  /** Left edge, PDF units. */
  x: number;
  /** Baseline, PDF units (grows upwards). */
  y: number;
  width: number;
  fontSize: number;
}

export interface Segment {
  x0: number;
  x1: number;
  text: string;
}

export interface Line {
  y: number;
  fontSize: number;
  x0: number;
  x1: number;
  segments: Segment[];
  text: string;
}

const COLUMN_GAP_EM = 1.0;
const WORD_GAP_EM = 0.12;

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Groups positioned runs into lines and splits each line into segments on column-sized gaps. */
export function buildLines(items: PositionedText[]): Line[] {
  const runs = items.filter(
    (i) => i.str.trim().length > 0 && Number.isFinite(i.x) && Number.isFinite(i.y),
  );
  runs.sort((a, b) => b.y - a.y || a.x - b.x);

  const rawLines: PositionedText[][] = [];
  for (const run of runs) {
    const current = rawLines[rawLines.length - 1];
    const ref = current?.[0];
    const tolerance = ref ? Math.max(2, 0.45 * Math.min(run.fontSize, ref.fontSize)) : 0;
    if (current && ref && Math.abs(ref.y - run.y) <= tolerance) current.push(run);
    else rawLines.push([run]);
  }

  return rawLines.map((runsInLine) => {
    runsInLine.sort((a, b) => a.x - b.x);
    const fontSize = Math.max(...runsInLine.map((r) => r.fontSize)) || 10;
    const segments: Segment[] = [];
    let seg: Segment | null = null;
    let prevEnd = -Infinity;
    for (const run of runsInLine) {
      const gap = run.x - prevEnd;
      if (!seg || gap > COLUMN_GAP_EM * fontSize) {
        seg = { x0: run.x, x1: run.x + run.width, text: run.str.trim() };
        segments.push(seg);
      } else {
        const needsSpace =
          gap > WORD_GAP_EM * fontSize && !seg.text.endsWith(' ') && !run.str.startsWith(' ');
        seg.text = (seg.text + (needsSpace ? ' ' : '') + run.str).replace(/\s+/g, ' ').trim();
        seg.x1 = Math.max(seg.x1, run.x + run.width);
      }
      prevEnd = Math.max(prevEnd, run.x + run.width);
    }
    return {
      y: median(runsInLine.map((r) => r.y)),
      fontSize,
      x0: segments[0]!.x0,
      x1: Math.max(...segments.map((s) => s.x1)),
      segments,
      text: segments.map((s) => s.text).join(' '),
    };
  });
}

/** Body text size: the font size carrying the most characters on the page. */
export function bodyFontSize(lines: Line[]): number {
  const weight = new Map<number, number>();
  for (const line of lines) {
    const size = Math.round(line.fontSize * 2) / 2;
    weight.set(size, (weight.get(size) ?? 0) + line.text.length);
  }
  let best = 10;
  let bestWeight = -1;
  for (const [size, w] of weight) {
    if (w > bestWeight) {
      best = size;
      bestWeight = w;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Repeated headers / footers / page numbers
// ---------------------------------------------------------------------------------------------

const PAGE_NUMBER = /^(page\s*)?[-–—]?\s*\d{1,4}\s*[-–—]?(\s*(of|\/)\s*\d{1,4})?$/i;

function normalizeBoilerplate(text: string): string {
  return text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

export interface PageBounds {
  bottom: number;
  top: number;
}

/**
 * Removes running headers/footers that repeat across pages (they pollute every chunk and
 * search result) and bare page numbers.
 *
 * Only lines physically inside the top/bottom margin band are candidates. Without that, body
 * lines that differ only by a number ("Results for region 1", "... region 2") would normalise to
 * the same key and be wrongly deleted on short pages.
 */
export function stripRunningHeadersFooters(pages: Line[][], bounds?: PageBounds[]): Line[][] {
  const zone = 2;
  const inMargin = (line: Line, idx: number, lines: Line[], pageIdx: number) => {
    const inEdge = idx < zone || idx >= lines.length - zone;
    const b = bounds?.[pageIdx];
    if (!b) return inEdge;
    const band = (b.top - b.bottom) * 0.1;
    return inEdge && (line.y >= b.top - band || line.y <= b.bottom + band);
  };

  const counts = new Map<string, number>();
  pages.forEach((lines, pageIdx) => {
    const keys = new Set(
      lines
        .filter((l, i) => inMargin(l, i, lines, pageIdx))
        .map((l) => normalizeBoilerplate(l.text)),
    );
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  const repeated = new Set([...counts].filter(([, c]) => c >= threshold).map(([k]) => k));

  return pages.map((lines, pageIdx) =>
    lines.filter((line, idx) => {
      if (!inMargin(line, idx, lines, pageIdx)) return true;
      if (PAGE_NUMBER.test(line.text.trim())) return false;
      return !(pages.length >= 3 && repeated.has(normalizeBoilerplate(line.text)));
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

interface Interval {
  x0: number;
  x1: number;
}

function overlap(a: Interval, b: Interval): number {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
}

/** Column bands from the segments of the most "complete" rows. */
export function inferColumns(lines: Line[], fontSize: number): Interval[] {
  const maxCount = Math.max(...lines.map((l) => l.segments.length));
  const minCount = Math.max(2, Math.round(maxCount * 0.6));
  const intervals = lines
    .filter((l) => l.segments.length >= minCount)
    .flatMap((l) => l.segments.map((s) => ({ x0: s.x0, x1: s.x1 })))
    .sort((a, b) => a.x0 - b.x0);

  const merged: Interval[] = [];
  const tolerance = 0.3 * fontSize;
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.x0 <= last.x1 + tolerance) last.x1 = Math.max(last.x1, iv.x1);
    else merged.push({ ...iv });
  }
  return merged;
}

function assignColumn(seg: Segment, columns: Interval[]): number {
  let best = 0;
  let bestScore = -Infinity;
  columns.forEach((col, i) => {
    const ov = overlap(seg, col);
    const score = ov > 0 ? ov : -Math.abs((seg.x0 + seg.x1) / 2 - (col.x0 + col.x1) / 2);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

export function linesToTableRows(lines: Line[], fontSize: number): string[][] {
  const columns = inferColumns(lines, fontSize);
  const rows: string[][] = [];
  for (const line of lines) {
    const cells = columns.map(() => '');
    for (const seg of line.segments) {
      const c = assignColumn(seg, columns);
      cells[c] = cells[c] ? `${cells[c]} ${seg.text}` : seg.text;
    }
    const filled = cells.filter(Boolean).length;
    const prev = rows[rows.length - 1];
    // A wrapped cell: first column empty and only a few cells filled → continuation of previous row.
    if (prev && !cells[0] && filled <= Math.max(1, Math.floor(columns.length / 2))) {
      cells.forEach((text, i) => {
        if (text) prev[i] = prev[i] ? `${prev[i]} ${text}` : text;
      });
    } else {
      rows.push(cells);
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Page → blocks
// ---------------------------------------------------------------------------------------------

type Region =
  | { kind: 'table'; lines: Line[] }
  | { kind: 'columns'; lines: Line[] }
  | { kind: 'text'; lines: Line[] };

function isMultiSegment(line: Line): boolean {
  return line.segments.length >= 2;
}

/** Splits a page's lines into table / multi-column / plain text regions, in reading order. */
export function segmentRegions(lines: Line[], bodySize: number): Region[] {
  const regions: Region[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!isMultiSegment(lines[i]!)) {
      const last = regions[regions.length - 1];
      if (last?.kind === 'text') last.lines.push(lines[i]!);
      else regions.push({ kind: 'text', lines: [lines[i]!] });
      i++;
      continue;
    }

    // Grow a run of multi-segment lines; allow single-segment wrapped-cell lines inside it.
    const run: Line[] = [lines[i]!];
    const runLeft = lines[i]!.x0;
    let j = i + 1;
    while (j < lines.length) {
      const line = lines[j]!;
      const prev = run[run.length - 1]!;
      const verticalGap = prev.y - line.y;
      if (verticalGap > 3 * Math.max(prev.fontSize, line.fontSize)) break;
      if (isMultiSegment(line)) {
        run.push(line);
        j++;
        continue;
      }
      const next = lines[j + 1];
      const indented = line.x0 > runLeft + 2 * bodySize;
      if (indented && next && isMultiSegment(next)) {
        run.push(line);
        j++;
        continue;
      }
      break;
    }

    const multi = run.filter(isMultiSegment);
    const columns = multi.length >= 2 ? inferColumns(multi, bodySize) : [];
    if (multi.length >= 2 && columns.length >= 2) {
      const avgChars =
        multi.flatMap((l) => l.segments).reduce((n, s) => n + s.text.length, 0) /
        Math.max(1, multi.flatMap((l) => l.segments).length);
      // Two wide bands of long text = a two-column page layout, not a table.
      const kind = columns.length === 2 && avgChars >= 35 ? 'columns' : 'table';
      if (kind === 'columns') {
        // The longer column keeps going after the shorter one ends: absorb its trailing lines.
        const rightStart = columns[1]!.x0 - bodySize;
        while (j < lines.length) {
          const line = lines[j]!;
          const prev = run[run.length - 1]!;
          if (prev.y - line.y > 3 * Math.max(prev.fontSize, line.fontSize)) break;
          if (line.segments.length !== 1 || line.x0 < rightStart) break;
          run.push(line);
          j++;
        }
      }
      regions.push({ kind, lines: run });
    } else {
      const last = regions[regions.length - 1];
      if (last?.kind === 'text') last.lines.push(...run);
      else regions.push({ kind: 'text', lines: [...run] });
    }
    i = j;
  }
  return regions;
}

const BULLET = /^([•●▪◦‣\-–*]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s+/i;

function joinLines(a: string, b: string): string {
  // De-hyphenate words split across lines: "infor-" + "mation" → "information".
  if (/[a-z]-$/i.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  return `${a} ${b}`;
}

function textRegionToBlocks(
  lines: Line[],
  bodySize: number,
  page: number,
  headingSizes: number[],
): Block[] {
  const blocks: Block[] = [];
  let para: { text: string; lastY: number; size: number } | null = null;

  const flush = () => {
    if (para?.text.trim()) blocks.push({ type: 'paragraph', text: para.text.trim(), page });
    para = null;
  };

  for (const line of lines) {
    const text = line.text.trim();
    if (!text) continue;
    const isHeading =
      line.fontSize >= bodySize * 1.15 &&
      text.length <= 150 &&
      !/[.:;,]$/.test(text) &&
      /\p{L}/u.test(text);

    if (isHeading) {
      flush();
      const prev = blocks[blocks.length - 1];
      const level = Math.min(3, headingSizes.findIndex((s) => line.fontSize >= s - 0.25) + 1 || 3);
      // Multi-line headings of the same size merge into one.
      if (prev?.type === 'heading' && prev.level === level && prev.page === page)
        prev.text += ` ${text}`;
      else blocks.push({ type: 'heading', level, text, page });
      continue;
    }

    const startsNew =
      !para ||
      (para as { lastY: number }).lastY - line.y > 1.8 * Math.max(line.fontSize, bodySize) ||
      BULLET.test(text);
    if (startsNew) {
      flush();
      para = { text, lastY: line.y, size: line.fontSize };
    } else if (para) {
      const p = para as { text: string; lastY: number };
      p.text = joinLines(p.text, text);
      p.lastY = line.y;
    }
  }
  flush();
  return blocks;
}

function columnsRegionToBlocks(
  lines: Line[],
  bodySize: number,
  page: number,
  headingSizes: number[],
): Block[] {
  const columns = inferColumns(lines.filter(isMultiSegment), bodySize);
  const split = columns[1]!.x0 - bodySize * 0.5;
  const left: Line[] = [];
  const right: Line[] = [];
  for (const line of lines) {
    const l = line.segments.filter((s) => s.x0 < split);
    const r = line.segments.filter((s) => s.x0 >= split);
    const mk = (segs: Segment[]): Line => ({
      ...line,
      segments: segs,
      x0: segs[0]!.x0,
      x1: Math.max(...segs.map((s) => s.x1)),
      text: segs.map((s) => s.text).join(' '),
    });
    if (l.length) left.push(mk(l));
    if (r.length) right.push(mk(r));
  }
  return [
    ...textRegionToBlocks(left, bodySize, page, headingSizes),
    ...textRegionToBlocks(right, bodySize, page, headingSizes),
  ];
}

/** Distinct font sizes larger than body text, biggest first → heading levels 1, 2, 3. */
export function headingFontSizes(lines: Line[], bodySize: number): number[] {
  return [...new Set(lines.map((l) => Math.round(l.fontSize * 2) / 2))]
    .filter((s) => s >= bodySize * 1.15)
    .sort((a, b) => b - a);
}

/** Converts one page's lines into ordered blocks. Pass document-wide sizes for consistent levels. */
export function pageToBlocks(
  lines: Line[],
  page: number,
  docBodySize?: number,
  docHeadingSizes?: number[],
): Block[] {
  if (!lines.length) return [];
  const bodySize = docBodySize ?? bodyFontSize(lines);
  const headingSizes = docHeadingSizes ?? headingFontSizes(lines, bodySize);

  const blocks: Block[] = [];
  for (const region of segmentRegions(lines, bodySize)) {
    if (region.kind === 'table') {
      const rows = linesToTableRows(region.lines, bodySize).filter((r) => r.some(Boolean));
      if (rows.length >= 2) blocks.push({ type: 'table', rows, page });
      else blocks.push(...textRegionToBlocks(region.lines, bodySize, page, headingSizes));
    } else if (region.kind === 'columns') {
      blocks.push(...columnsRegionToBlocks(region.lines, bodySize, page, headingSizes));
    } else {
      blocks.push(...textRegionToBlocks(region.lines, bodySize, page, headingSizes));
    }
  }
  return blocks;
}

/** Renders rows as a GitHub-flavoured Markdown table. */
export function rowsToMarkdown(rows: string[][]): string {
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const esc = (c: string) => c.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const line = (r: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => esc(r[i] ?? '')).join(' | ')} |`;
  return [
    line(rows[0]!),
    `| ${Array(width).fill('---').join(' | ')} |`,
    ...rows.slice(1).map(line),
  ].join('\n');
}
