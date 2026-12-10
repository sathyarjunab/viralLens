import { describe, expect, it } from 'vitest';
import {
  buildLines,
  rowsToMarkdown,
  stripRunningHeadersFooters,
  type PositionedText,
} from './layout.js';

const t = (str: string, x: number, y: number, size = 10): PositionedText => ({
  str,
  x,
  y,
  width: str.length * size * 0.5,
  fontSize: size,
});

describe('buildLines', () => {
  it('groups runs on the same baseline and orders lines top to bottom', () => {
    const lines = buildLines([t('second', 50, 680), t('first', 50, 700), t('line', 85, 700.6)]);
    expect(lines.map((l) => l.text)).toEqual(['first line', 'second']);
  });

  it('splits a line into segments at column-sized gaps only', () => {
    const [line] = buildLines([t('Annual', 50, 700), t('leave', 82, 700), t('20', 200, 700)]);
    expect(line!.segments.map((s) => s.text)).toEqual(['Annual leave', '20']);
  });
});

describe('stripRunningHeadersFooters', () => {
  const bounds = Array(4).fill({ bottom: 0, top: 842 });

  it('drops text repeated on most pages and bare page numbers', () => {
    const page = (n: number) =>
      buildLines([
        t('ACME Confidential', 50, 800),
        t(`Body text unique to page ${n}`, 50, 600),
        t(`${n}`, 290, 30),
      ]);
    const cleaned = stripRunningHeadersFooters([page(1), page(2), page(3), page(4)], bounds);
    for (const [i, lines] of cleaned.entries()) {
      expect(lines.map((l) => l.text)).toEqual([`Body text unique to page ${i + 1}`]);
    }
  });

  it('keeps body lines that only differ by a number (regression)', () => {
    const page = (n: number) => buildLines([t(`Results for region ${n}`, 50, 600)]);
    const cleaned = stripRunningHeadersFooters([page(1), page(2), page(3)], bounds);
    expect(cleaned.flat().map((l) => l.text)).toEqual([
      'Results for region 1',
      'Results for region 2',
      'Results for region 3',
    ]);
  });
});

describe('rowsToMarkdown', () => {
  it('escapes pipes and pads short rows', () => {
    expect(rowsToMarkdown([['a', 'b'], ['x|y']])).toBe('| a | b |\n| --- | --- |\n| x\\|y |  |');
  });
});
