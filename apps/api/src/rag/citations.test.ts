import { describe, expect, it } from 'vitest';
import { verifyCitations } from './citations.js';

const valid = new Set([1, 2, 3, 4, 5]);

describe('verifyCitations', () => {
  it('renumbers markers in order of first use', () => {
    const v = verifyCitations('Leave is 25 days [4]. Sick leave is 12 days [2][4].', valid);
    expect(v.text).toBe('Leave is 25 days [1]. Sick leave is 12 days [2][1].');
    expect(v.cited).toEqual([4, 2]);
    expect(v.notFound).toBe(false);
  });

  it('drops markers for sources that were never retrieved', () => {
    const v = verifyCitations('A [1]. B [9]. C [2, 9].', valid);
    expect(v.text).toBe('A [1]. B. C [2].');
    expect(v.droppedMarkers).toEqual([9]);
  });

  it('treats an answer with no valid citation as not found', () => {
    expect(verifyCitations('The answer is 42.', valid).notFound).toBe(true);
    expect(verifyCitations('The answer is 42 [17].', valid).notFound).toBe(true);
  });

  it('recognises the NOT_FOUND token', () => {
    expect(verifyCitations('NOT_FOUND', valid).notFound).toBe(true);
    expect(verifyCitations('  NOT_FOUND\n', valid).notFound).toBe(true);
    expect(verifyCitations('', valid).notFound).toBe(true);
  });

  it('handles comma-separated groups and keeps Markdown intact', () => {
    const v = verifyCitations(
      '- **Hosting**: 4,200 USD [3, 5]\n- **Support**: 1,150 USD [5]',
      valid,
    );
    expect(v.text).toBe('- **Hosting**: 4,200 USD [1][2]\n- **Support**: 1,150 USD [2]');
  });
});
