import { describe, expect, it } from 'vitest';
import { chunkBlocks } from './chunker.js';
import type { Block } from './types.js';

const para = (text: string, page = 1): Block => ({ type: 'paragraph', text, page });
const sentence = (i: number) =>
  `Sentence number ${i} talks about policy clause ${i} in some detail here.`;

describe('chunkBlocks', () => {
  it('never lets a chunk span two sections', () => {
    const chunks = chunkBlocks([
      { type: 'heading', level: 1, text: 'Leave', page: 1 },
      para('Annual leave is 20 days.'),
      { type: 'heading', level: 1, text: 'Security', page: 2 },
      para('Laptops are encrypted.', 2),
    ]);
    expect(chunks.map((c) => [c.headingPath, c.content])).toEqual([
      ['Leave', 'Annual leave is 20 days.'],
      ['Security', 'Laptops are encrypted.'],
    ]);
  });

  it('tracks nested heading paths', () => {
    const chunks = chunkBlocks([
      { type: 'heading', level: 1, text: 'Handbook', page: 1 },
      { type: 'heading', level: 2, text: 'Leave', page: 1 },
      { type: 'heading', level: 3, text: 'Sick leave', page: 1 },
      para('Ten days.'),
      { type: 'heading', level: 2, text: 'Security', page: 2 },
      para('Encrypt.', 2),
    ]);
    expect(chunks.map((c) => c.headingPath)).toEqual([
      'Handbook › Leave › Sick leave',
      'Handbook › Security',
    ]);
  });

  it('splits long tables by rows and repeats the header in every part', () => {
    const rows = [['Item', 'Price']];
    for (let i = 0; i < 300; i++)
      rows.push([`Product ${i} with a longer descriptive name`, `${i}.99`]);
    const chunks = chunkBlocks([{ type: 'table', rows, page: 4 }], { maxTokens: 300 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.kind).toBe('table');
      expect(c.content.startsWith('| Item | Price |\n| --- | --- |')).toBe(true);
      expect(c.pageStart).toBe(4);
      expect(c.tokenCount).toBeLessThanOrEqual(330);
    }
    // Every row appears exactly once across the parts.
    const all = chunks.map((c) => c.content).join('\n');
    for (let i = 0; i < 300; i++) expect(all.split(`| Product ${i} with`).length - 1).toBe(1);
  });

  it('moves a short caption into the table chunk', () => {
    const chunks = chunkBlocks([
      para('Table 2: Fees by service', 3),
      {
        type: 'table',
        rows: [
          ['Service', 'Fee'],
          ['Hosting', '4,200'],
        ],
        page: 3,
      },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toMatch(/^Table 2: Fees by service\n\n\| Service \| Fee \|/);
  });

  it('packs prose up to the target size with page ranges and overlap', () => {
    const blocks: Block[] = [];
    for (let i = 0; i < 60; i++) blocks.push(para(sentence(i), 1 + Math.floor(i / 20)));
    const chunks = chunkBlocks(blocks, { targetTokens: 200, overlapTokens: 30 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.tokenCount).toBeLessThanOrEqual(260);
    expect(chunks[0]!.pageStart).toBe(1);
    expect(chunks[chunks.length - 1]!.pageEnd).toBe(3);
    // Overlap: the start of chunk 2 repeats the end of chunk 1.
    const lastSentenceOfFirst = chunks[0]!.content.split('\n\n').pop()!;
    expect(chunks[1]!.content.startsWith(lastSentenceOfFirst)).toBe(true);
  });

  it('splits a single oversized paragraph on sentence boundaries', () => {
    const huge = Array.from({ length: 200 }, (_, i) => sentence(i)).join(' ');
    const chunks = chunkBlocks([para(huge)], { targetTokens: 300, maxTokens: 500 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.content).toMatch(/\.$/);
  });

  it('numbers chunks in order', () => {
    const chunks = chunkBlocks([
      para('a'),
      { type: 'heading', level: 1, text: 'H', page: 1 },
      para('b'),
    ]);
    expect(chunks.map((c) => c.ordinal)).toEqual([0, 1]);
  });
});
