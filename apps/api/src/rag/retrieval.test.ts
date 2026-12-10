import { describe, expect, it } from 'vitest';
import { passesRelevanceGate, reciprocalRankFusion, type RetrievedChunk } from './retrieval.js';

const r = (similarity: number | null, keywordHit = false) =>
  ({ similarity, keywordHit }) as RetrievedChunk;

describe('reciprocalRankFusion', () => {
  it('rewards items ranked well by both retrievers', () => {
    const scores = reciprocalRankFusion([
      ['a', 'b', 'c'],
      ['c', 'a', 'd'],
    ]);
    const order = [...scores].sort((x, y) => y[1] - x[1]).map(([id]) => id);
    // a: ranks 1 and 2; c: ranks 3 and 1; b and d appear in one list only.
    expect(order).toEqual(['a', 'c', 'b', 'd']);
  });
});

describe('passesRelevanceGate', () => {
  it('fails with no results', () => expect(passesRelevanceGate([], 0.3)).toBe(false));
  it('passes on a strong vector match', () =>
    expect(passesRelevanceGate([r(0.5)], 0.3)).toBe(true));
  it('fails on only weak matches', () =>
    expect(passesRelevanceGate([r(0.1), r(0.2)], 0.3)).toBe(false));
  it('lets strong keyword evidence carry a slightly weak vector match', () => {
    expect(passesRelevanceGate([r(0.25, true), r(0.2, true)], 0.3)).toBe(true);
    expect(passesRelevanceGate([r(0.1, true), r(0.1, true)], 0.3)).toBe(false);
  });
});
