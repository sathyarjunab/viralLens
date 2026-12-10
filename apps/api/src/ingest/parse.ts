import path from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import { UnsupportedMediaError } from '../lib/errors.js';
import { parseDocx } from './docx.js';
import { parsePdf, type PdfParseOptions } from './pdf/parse-pdf.js';
import { parseText } from './text.js';
import type { ParsedDocument } from './types.js';

export type FileKind = 'pdf' | 'docx' | 'markdown' | 'plain';

export const MIME_BY_KIND: Record<FileKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  markdown: 'text/markdown',
  plain: 'text/plain',
};

function isUtf8Text(buffer: Buffer): boolean {
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decides what a file really is from its bytes (magic numbers), not from the name or the
 * browser-supplied MIME type, which are trivially spoofed.
 */
export async function detectFileKind(buffer: Buffer, filename: string): Promise<FileKind> {
  const ext = path.extname(filename).toLowerCase();
  const sniffed = await fileTypeFromBuffer(buffer);
  if (sniffed?.mime === 'application/pdf') return 'pdf';
  if (sniffed?.ext === 'docx') return 'docx';
  if (!sniffed && ['.txt', '.md', '.markdown'].includes(ext) && isUtf8Text(buffer)) {
    return ext === '.txt' ? 'plain' : 'markdown';
  }
  if (ext === '.doc') {
    throw new UnsupportedMediaError(
      'Old .doc files are not supported. Save it as .docx or PDF and try again.',
    );
  }
  throw new UnsupportedMediaError(
    'Unsupported file type. Upload a PDF, Word (.docx), Markdown or text file.',
  );
}

export async function parseFile(
  kind: FileKind,
  buffer: Buffer,
  pdfOptions: PdfParseOptions = {},
): Promise<ParsedDocument> {
  switch (kind) {
    case 'pdf':
      return parsePdf(buffer, pdfOptions);
    case 'docx':
      return parseDocx(buffer);
    case 'markdown':
      return parseText(buffer, 'markdown');
    case 'plain':
      return parseText(buffer, 'plain');
  }
}
