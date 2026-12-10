import { describe, expect, it } from 'vitest';
import {
  buildBlankPdf,
  buildPolicyPdf,
  buildTwoColumnPdf,
  buildVendorDocx,
  POLICY_V2,
} from '../../test/fixtures/builders.js';
import { detectFileKind, parseFile } from './parse.js';
import { transcriptionMatchesTextLayer } from './pdf/parse-pdf.js';
import type { Block } from './types.js';

const allText = (blocks: Block[]) =>
  blocks.map((b) => (b.type === 'table' ? b.rows.flat().join(' ') : b.text)).join('\n');

describe('PDF parsing', () => {
  it('extracts a borderless table as rows, merging a wrapped cell into its row', async () => {
    const { blocks } = await parseFile('pdf', await buildPolicyPdf());
    const table = blocks.find((b) => b.type === 'table');
    expect(table?.type === 'table' && table.rows).toEqual([
      ['Leave type', 'Days per year', 'Carry over', 'Notes'],
      ['Annual leave', '20', '5 days', 'Book 2 weeks ahead'],
      ['Sick leave', '10', 'None', 'Doctor note after 3 days'],
      ['Parental leave', '16 weeks', 'None', 'Full pay for the first 8 weeks'],
      ['Bereavement', '5', 'None', 'Immediate family'],
    ]);
    expect(table?.page).toBe(2);
  });

  it('removes running headers, footers and page numbers', async () => {
    const { blocks, pageCount } = await parseFile('pdf', await buildPolicyPdf());
    expect(pageCount).toBe(3);
    const text = allText(blocks);
    expect(text).not.toMatch(/Confidential/);
    expect(text).not.toMatch(/Page \d of 3/);
  });

  it('re-joins words hyphenated across line breaks', async () => {
    const { blocks } = await parseFile('pdf', await buildPolicyPdf());
    expect(allText(blocks)).toContain('Reimbursement is paid');
  });

  it('detects headings with document-wide levels', async () => {
    const { blocks } = await parseFile('pdf', await buildPolicyPdf());
    const headings = blocks
      .filter((b) => b.type === 'heading')
      .map((b) => [b.text, b.type === 'heading' && b.level]);
    expect(headings).toEqual([
      ['Employee Handbook 2024', 1],
      ['1. Working Arrangements', 2],
      ['1.1 Expenses', 3],
      ['2. Leave Entitlements', 2],
      ['3. Security', 2],
    ]);
  });

  it('reads a two-column page column by column, not across', async () => {
    const { blocks } = await parseFile('pdf', await buildTwoColumnPdf());
    const paragraphs = blocks
      .filter((b) => b.type === 'paragraph')
      .map((b) => b.type === 'paragraph' && b.text);
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toMatch(/^The left column begins.*throughout April\.$/);
    expect(paragraphs[1]).toMatch(/^The right column continues.*this year\.$/);
  });

  it('reflects the values of the version it was given', async () => {
    const { blocks } = await parseFile('pdf', await buildPolicyPdf(POLICY_V2));
    expect(allText(blocks)).toContain('26 weeks');
    expect(allText(blocks)).not.toContain('16 weeks');
  });

  it('fails clearly on a PDF with no text layer and no vision model', async () => {
    await expect(parseFile('pdf', await buildBlankPdf())).rejects.toThrow(/No readable text/);
  });

  it('fails clearly on a corrupt PDF', async () => {
    const corrupt = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 7)]);
    await expect(parseFile('pdf', corrupt)).rejects.toThrow(/could not be opened/);
  });
});

describe('DOCX parsing', () => {
  it('keeps headings, paragraphs and tables', async () => {
    const { blocks } = await parseFile('docx', await buildVendorDocx());
    expect(blocks[0]).toMatchObject({ type: 'heading', text: 'Master Services Agreement' });
    expect(allText(blocks)).toContain('60 days written notice');
    const table = blocks.find((b) => b.type === 'table');
    expect(table?.type === 'table' && table.rows[1]).toEqual(['Hosting', '4,200', '99.9%']);
  });
});

describe('file type detection', () => {
  it('trusts bytes, not the file name', async () => {
    expect(await detectFileKind(await buildPolicyPdf(), 'renamed.txt')).toBe('pdf');
    expect(await detectFileKind(await buildVendorDocx(), 'contract.docx')).toBe('docx');
    expect(await detectFileKind(Buffer.from('# Notes\n\nhello'), 'notes.md')).toBe('markdown');
    expect(await detectFileKind(Buffer.from('hello'), 'notes.txt')).toBe('plain');
  });

  it('rejects executables and binary files disguised as documents', async () => {
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(300, 1)]);
    await expect(detectFileKind(exe, 'invoice.pdf')).rejects.toThrow(/Unsupported file type/);
    await expect(detectFileKind(Buffer.from([0x68, 0x00, 0x69]), 'a.txt')).rejects.toThrow(
      /Unsupported/,
    );
  });
});

describe('vision transcription guard', () => {
  const textLayer = 'Leave type Days per year Annual leave 20 5 days Sick leave 10 None';

  it('accepts a faithful transcription', () => {
    const md =
      '| Leave type | Days per year |\n| --- | --- |\n| Annual leave | 20 |\n| Sick leave | 10 |';
    expect(transcriptionMatchesTextLayer(md, textLayer)).toBe(true);
  });

  it('rejects a transcription that changes figures', () => {
    const md =
      '| Leave type | Days per year |\n| --- | --- |\n| Annual leave | 25 |\n| Sick leave | 12 |\n| Holiday | 30 |';
    expect(transcriptionMatchesTextLayer(md, textLayer)).toBe(false);
  });
});
