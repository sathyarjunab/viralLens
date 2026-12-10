/**
 * Structure-aware chunking.
 *
 * - Chunks never cross a heading boundary, so each chunk has one clear section path.
 * - Tables are never split mid-row; a long table is split into row groups that each repeat the
 *   header row, so every chunk is a self-explanatory table on its own.
 * - Prose chunks target ~450 tokens with a small sentence overlap so facts at a boundary survive.
 * - Every chunk keeps its page range for citations.
 */
import { rowsToMarkdown } from './pdf/layout.js';
import { countTokens } from './tokens.js';
import type { Block } from './types.js';

export interface Chunk {
  ordinal: number;
  kind: 'text' | 'table';
  content: string;
  headingPath: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  tokenCount: number;
}

export interface ChunkOptions {
  targetTokens?: number;
  maxTokens?: number;
  overlapTokens?: number;
}

interface Piece {
  text: string;
  tokens: number;
  page: number | null;
}

function splitSentences(text: string): string[] {
  const parts = text.match(/[^.!?\n]+(?:[.!?]+["')\]]*|\n|$)\s*/g) ?? [text];
  return parts.map((s) => s.trim()).filter(Boolean);
}

function pageRange(pages: (number | null)[]): { pageStart: number | null; pageEnd: number | null } {
  const nums = pages.filter((p): p is number => p !== null);
  return nums.length
    ? { pageStart: Math.min(...nums), pageEnd: Math.max(...nums) }
    : { pageStart: null, pageEnd: null };
}

export function chunkBlocks(blocks: Block[], opts: ChunkOptions = {}): Chunk[] {
  const target = opts.targetTokens ?? 450;
  const max = opts.maxTokens ?? 700;
  const overlap = opts.overlapTokens ?? 60;

  const chunks: Chunk[] = [];
  const headings: string[] = [];
  let buffer: Piece[] = [];
  let bufferTokens = 0;
  let lastParagraph: Piece | null = null;

  const headingPath = () => headings.filter(Boolean).join(' › ') || null;

  const emit = (kind: Chunk['kind'], content: string, pages: (number | null)[]) => {
    const text = content.trim();
    if (!text) return;
    chunks.push({
      ordinal: chunks.length,
      kind,
      content: text,
      headingPath: headingPath(),
      tokenCount: countTokens(text),
      ...pageRange(pages),
    });
  };

  const flush = (keepOverlap: boolean) => {
    if (!buffer.length) return;
    emit(
      'text',
      buffer.map((p) => p.text).join('\n\n'),
      buffer.map((p) => p.page),
    );
    if (keepOverlap && overlap > 0) {
      // Seed the next chunk with the tail sentences of this one.
      const tail: Piece[] = [];
      let t = 0;
      const last = buffer[buffer.length - 1]!;
      for (const s of splitSentences(last.text).reverse()) {
        const n = countTokens(s);
        if (t + n > overlap) break;
        tail.unshift({ text: s, tokens: n, page: last.page });
        t += n;
      }
      buffer = tail.length
        ? [{ text: tail.map((x) => x.text).join(' '), tokens: t, page: last.page }]
        : [];
      bufferTokens = t;
    } else {
      buffer = [];
      bufferTokens = 0;
    }
  };

  const addPiece = (piece: Piece) => {
    if (bufferTokens > 0 && bufferTokens + piece.tokens > target) flush(true);
    buffer.push(piece);
    bufferTokens += piece.tokens;
  };

  for (const block of blocks) {
    if (block.type === 'heading') {
      flush(false);
      lastParagraph = null;
      headings.length = Math.max(0, block.level - 1);
      headings[block.level - 1] = block.text;
      continue;
    }

    if (block.type === 'paragraph') {
      const tokens = countTokens(block.text);
      if (tokens <= max) {
        const piece = { text: block.text, tokens, page: block.page };
        addPiece(piece);
        lastParagraph = piece;
      } else {
        // Oversized paragraph: pack its sentences.
        let acc: string[] = [];
        let accTokens = 0;
        for (const sentence of splitSentences(block.text)) {
          const n = countTokens(sentence);
          if (accTokens + n > target && acc.length) {
            addPiece({ text: acc.join(' '), tokens: accTokens, page: block.page });
            acc = [];
            accTokens = 0;
          }
          acc.push(sentence);
          accTokens += n;
        }
        if (acc.length) addPiece({ text: acc.join(' '), tokens: accTokens, page: block.page });
        lastParagraph = null;
      }
      continue;
    }

    // Table: its own chunk(s), header repeated, with a short preceding caption as context.
    const captionPiece =
      lastParagraph && lastParagraph.tokens <= 40 && lastParagraph.page === block.page
        ? lastParagraph
        : null;
    // The caption moves into the table chunk instead of lingering as a tiny text chunk.
    if (captionPiece && buffer[buffer.length - 1] === captionPiece) {
      buffer.pop();
      bufferTokens -= captionPiece.tokens;
    }
    flush(false);
    const caption = captionPiece ? `${captionPiece.text}\n\n` : '';
    lastParagraph = null;
    const [header, ...body] = block.rows;
    if (!header) continue;
    const note = block.fromVision
      ? '_(Transcribed from a scanned page — verify figures against the original.)_\n\n'
      : '';
    const headerTokens = countTokens(rowsToMarkdown([header]));
    let group: string[][] = [];
    let groupTokens = headerTokens;
    const flushTable = () => {
      emit('table', caption + note + rowsToMarkdown([header, ...group]), [block.page]);
      group = [];
      groupTokens = headerTokens;
    };
    for (const row of body.length ? body : []) {
      const n = countTokens(row.join(' | ')) + 4;
      if (group.length && groupTokens + n > max) flushTable();
      group.push(row);
      groupTokens += n;
    }
    if (group.length || !body.length) flushTable();
  }
  flush(false);
  return chunks;
}
