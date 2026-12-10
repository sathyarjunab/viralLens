import type { Block, ParsedDocument } from './types.js';

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, '|').trim());
}

/**
 * Parses Markdown (or plain text, which is Markdown without markup) into blocks.
 * Used for .md/.txt uploads and for vision-model transcriptions of scanned pages.
 */
export function markdownToBlocks(markdown: string, page: number | null = null): Block[] {
  const blocks: Block[] = [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let inFence = false;

  const flush = () => {
    const text = para.join('\n').trim();
    if (text) blocks.push({ type: 'paragraph', text, page });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      para.push(line);
      continue;
    }
    if (inFence) {
      para.push(line);
      continue;
    }

    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      blocks.push({
        type: 'heading',
        level: Math.min(3, heading[1]!.length),
        text: heading[2]!,
        page,
      });
      continue;
    }

    if (TABLE_ROW.test(line) && TABLE_DIVIDER.test(lines[i + 1] ?? '')) {
      flush();
      const rows = [splitRow(line)];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) {
        rows.push(splitRow(lines[i]!));
        i++;
      }
      i--;
      blocks.push({ type: 'table', rows, page });
      continue;
    }

    if (!line.trim()) {
      flush();
      continue;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

export function parseText(buffer: Buffer, kind: 'markdown' | 'plain'): ParsedDocument {
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  const blocks =
    kind === 'markdown'
      ? markdownToBlocks(text)
      : text
          .replace(/\r\n?/g, '\n')
          .split(/\n\s*\n/)
          .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
          .filter(Boolean)
          .map((p): Block => ({ type: 'paragraph', text: p, page: null }));
  return { blocks, pageCount: null, warnings: [] };
}
