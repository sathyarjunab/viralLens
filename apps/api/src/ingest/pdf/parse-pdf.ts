import { createRequire } from 'node:module';
import path from 'node:path';
import { LIMITS } from '@docchat/shared';
import { markdownToBlocks } from '../text.js';
import { UnreadableDocumentError, type Block, type ParsedDocument } from '../types.js';
import {
  bodyFontSize,
  buildLines,
  headingFontSizes,
  pageToBlocks,
  stripRunningHeadersFooters,
  type Line,
  type PageBounds,
  type PositionedText,
} from './layout.js';

/** Transcribes a rendered page image to Markdown. Provided by the AI layer. */
export interface PageTranscriber {
  transcribe(png: Buffer, mode: 'scanned' | 'table'): Promise<string | null>;
}

export interface PdfParseOptions {
  transcriber?: PageTranscriber;
  /** Max pages sent to the vision model per document. */
  visionPageBudget?: number;
  onProgress?: (
    stage: 'parsing' | 'reading_scanned_pages',
    current: number,
    total: number,
  ) => Promise<void> | void;
}

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
// pdf.js requires a trailing '/', also on Windows (fs accepts forward slashes there).
const STANDARD_FONTS = path.join(pdfjsRoot, 'standard_fonts').replace(/\\/g, '/') + '/';

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjsPromise: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

const MIN_TEXT_CHARS_PER_PAGE = 25;

/** Words and numbers used to check a vision transcription against the PDF's own text layer. */
function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.,%$€£-]*/gu) ?? [])
    .map((t) => t.replace(/[.,]+$/, '').replace(/,/g, ''))
    .filter((t) => t.length >= 2);
}

/**
 * A vision transcription of a page that HAS a text layer is only trusted if nearly every word
 * and number it contains also appears in that text layer. This stops the model from inventing
 * or "correcting" figures — a wrong number in a table is worse than a messy table.
 */
export function transcriptionMatchesTextLayer(transcription: string, textLayer: string): boolean {
  const source = new Set(tokens(textLayer));
  const produced = tokens(transcription);
  if (produced.length === 0) return false;
  const found = produced.filter((t) => source.has(t)).length;
  return found / produced.length >= 0.9;
}

interface PageData {
  pageNumber: number;
  lines: Line[];
  rawText: string;
  bounds: PageBounds;
}

export async function parsePdf(
  buffer: Buffer,
  opts: PdfParseOptions = {},
): Promise<ParsedDocument> {
  const pdfjs = await loadPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    // pdf.js 6 never evaluates code from the PDF (font eval path removed); no scripting is enabled.
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONTS,
    verbosity: 0,
  });

  let doc: Awaited<typeof loadingTask.promise>;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === 'PasswordException') {
      throw new UnreadableDocumentError(
        'This PDF is password-protected. Remove the password and upload it again.',
      );
    }
    throw new UnreadableDocumentError('This file could not be opened as a PDF. It may be damaged.');
  }

  try {
    const total = doc.numPages;
    if (total > LIMITS.maxPdfPages) {
      throw new UnreadableDocumentError(
        `This PDF has ${total} pages; the limit is ${LIMITS.maxPdfPages}. Split it into smaller files.`,
      );
    }

    const pages: PageData[] = [];
    for (let p = 1; p <= total; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: PositionedText[] = [];
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const [a, b, c, d, e, f] = item.transform as number[];
        items.push({
          str: item.str,
          x: e!,
          y: f!,
          width: item.width,
          fontSize: Math.hypot(c!, d!) || Math.hypot(a!, b!) || item.height || 10,
        });
      }
      pages.push({
        pageNumber: p,
        lines: buildLines(items),
        rawText: items.map((i) => i.str).join(' '),
        bounds: {
          bottom: Math.min(page.view[1]!, page.view[3]!),
          top: Math.max(page.view[1]!, page.view[3]!),
        },
      });
      page.cleanup();
      if (p % 5 === 0 || p === total) await opts.onProgress?.('parsing', p, total);
    }

    const cleaned = stripRunningHeadersFooters(
      pages.map((p) => p.lines),
      pages.map((p) => p.bounds),
    );
    const docBody = bodyFontSize(cleaned.flat());
    const docHeadings = headingFontSizes(cleaned.flat(), docBody);
    const blocksByPage = new Map<number, Block[]>();
    pages.forEach((p, i) =>
      blocksByPage.set(p.pageNumber, pageToBlocks(cleaned[i]!, p.pageNumber, docBody, docHeadings)),
    );

    const warnings: string[] = [];
    const scanned = pages.filter(
      (p) => p.rawText.replace(/\s/g, '').length < MIN_TEXT_CHARS_PER_PAGE,
    );
    const tablePages = pages.filter((p) =>
      blocksByPage.get(p.pageNumber)!.some((b) => b.type === 'table'),
    );

    if (opts.transcriber && (opts.visionPageBudget ?? 0) > 0) {
      let budget = opts.visionPageBudget!;
      const work = [
        ...scanned.map((p) => ({ page: p, mode: 'scanned' as const })),
        ...tablePages.map((p) => ({ page: p, mode: 'table' as const })),
      ];
      const skippedScanned = Math.max(0, scanned.length - budget);
      let done = 0;
      for (const { page, mode } of work) {
        if (budget <= 0) break;
        budget--;
        const png = await renderPage(doc, page.pageNumber);
        const markdown = png
          ? await opts.transcriber.transcribe(png, mode).catch(() => null)
          : null;
        done++;
        await opts.onProgress?.(
          'reading_scanned_pages',
          done,
          Math.min(work.length, opts.visionPageBudget!),
        );
        if (!markdown?.trim()) continue;
        if (mode === 'table' && !transcriptionMatchesTextLayer(markdown, page.rawText)) continue;
        const blocks = markdownToBlocks(markdown, page.pageNumber).map((b) =>
          b.type === 'table' ? { ...b, fromVision: mode === 'scanned' } : b,
        );
        blocksByPage.set(page.pageNumber, blocks);
      }
      if (skippedScanned > 0) {
        warnings.push(
          `${skippedScanned} scanned page(s) were not read because of the per-document limit.`,
        );
      }
    } else if (scanned.length > 0) {
      warnings.push(
        `${scanned.length} page(s) look scanned and contain no selectable text; they were skipped.`,
      );
    }

    const blocks = pages.flatMap((p) => blocksByPage.get(p.pageNumber) ?? []);
    if (!blocks.length) {
      throw new UnreadableDocumentError(
        'No readable text was found in this PDF. If it is a scan, try a version with selectable text.',
      );
    }
    return { blocks, pageCount: total, warnings };
  } finally {
    await loadingTask.destroy();
  }
}

async function renderPage(
  doc: { getPage(n: number): Promise<import('pdfjs-dist/types/src/display/api.js').PDFPageProxy> },
  pageNumber: number,
): Promise<Buffer | null> {
  try {
    const { createCanvas } = await import('@napi-rs/canvas');
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, 1600 / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas: canvas as never, viewport }).promise;
    const png = canvas.toBuffer('image/png');
    page.cleanup();
    return png;
  } catch {
    return null;
  }
}
