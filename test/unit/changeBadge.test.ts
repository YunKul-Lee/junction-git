import { describe, expect, it } from 'vitest';
import { changeBadge, countDistinct } from '../../src/model/changeBadge';

describe('countDistinct', () => {
  it('counts a file listed as both staged and modified once', () => {
    expect(countDistinct([['/r/a', '/r/b'], ['/r/a', '/r/new'], []])).toBe(3);
  });
});

describe('changeBadge', () => {
  it('is hidden when nothing changed', () => {
    expect(changeBadge([])).toBeUndefined();
    expect(changeBadge([{ name: 'web', count: 0 }])).toBeUndefined();
  });

  it('shows the count of a single repository without a breakdown', () => {
    expect(changeBadge([{ name: 'web', count: 3 }])).toEqual({ value: 3, breakdown: [] });
  });

  it('adds up repositories and lists the changed ones', () => {
    expect(
      changeBadge([
        { name: 'web', count: 3 },
        { name: 'docs', count: 0 },
        { name: 'api', count: 2 },
      ]),
    ).toEqual({ value: 5, breakdown: ['web: 3', 'api: 2'] });
  });
});
