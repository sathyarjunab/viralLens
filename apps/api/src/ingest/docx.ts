import mammoth from 'mammoth';
import { parse, type HTMLElement } from 'node-html-parser';
import { UnreadableDocumentError, type Block, type ParsedDocument } from './types.js';

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function tableRows(table: HTMLElement): string[][] {
  return table
    .querySelectorAll('tr')
    .map((tr) => tr.querySelectorAll('th, td').map((cell) => clean(cell.text)))
    .filter((row) => row.some(Boolean));
}

/** DOCX → blocks via mammoth's semantic HTML (headings, lists and tables survive). */
export async function parseDocx(buffer: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer }, { includeDefaultStyleMap: true }));
  } catch {
    throw new UnreadableDocumentError('This file could not be opened as a Word document.');
  }

  const root = parse(html);
  const blocks: Block[] = [];
  for (const el of root.childNodes) {
    if (!('tagName' in el) || !el.tagName) continue;
    const node = el as HTMLElement;
    const tag = node.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      const text = clean(node.text);
      if (text)
        blocks.push({ type: 'heading', level: Math.min(3, Number(tag[1])), text, page: null });
    } else if (tag === 'table') {
      const rows = tableRows(node);
      if (rows.length) blocks.push({ type: 'table', rows, page: null });
    } else if (tag === 'ul' || tag === 'ol') {
      const items = node.querySelectorAll('li').map((li) => `- ${clean(li.text)}`);
      if (items.length) blocks.push({ type: 'paragraph', text: items.join('\n'), page: null });
    } else {
      const text = clean(node.text);
      if (text) blocks.push({ type: 'paragraph', text, page: null });
    }
  }

  if (!blocks.length)
    throw new UnreadableDocumentError('This Word document contains no readable text.');
  return { blocks, pageCount: null, warnings: [] };
}
