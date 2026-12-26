import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { RepoSnapshot } from '../../src/model/repoModel';
import { openElsewhere, worktreePath } from '../../src/model/worktrees';

describe('worktreePath', () => {
  const main = path.join(path.sep, 'w', 'repo');
  const folder = path.join(path.sep, 'w', 'repo.worktrees');

  it('sits beside the main folder, with / as -', () => {
    expect(worktreePath(main, 'feature/login', () => false)).toBe(path.join(folder, 'feature-login'));
  });

  it('adds a number while the path is taken', () => {
    const taken = [path.join(folder, 'feature-login'), path.join(folder, 'feature-login-1')];
    expect(worktreePath(main, 'feature/login', (p) => taken.includes(p))).toBe(path.join(folder, 'feature-login-2'));
  });
});

describe('openElsewhere', () => {
  const main = { path: '/r', branch: 'develop', isMain: true, missing: false, busy: false };
  const other = { path: '/w', branch: 'feature/x', isMain: false, missing: false, busy: false };
  const snap = {
    worktrees: [main, other],
    state: { head: 'develop', detached: false, dirty: false, merging: false },
  } as unknown as RepoSnapshot;

  it('finds only branches of other folders', () => {
    expect(openElsewhere(snap, 'feature/x')).toBe(other);
    expect(openElsewhere(snap, 'develop')).toBeUndefined();
    expect(openElsewhere(snap, 'nope')).toBeUndefined();
  });
});
