import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { RepoSnapshot } from '../../src/model/repoModel';
import { openElsewhere, worktreePath, worktreesDir } from '../../src/model/worktrees';

describe('worktreePath', () => {
  const folder = path.join(path.sep, 'w', 'repo.worktrees');

  it('writes / as -', () => {
    expect(worktreePath(folder, 'feature/login', () => false)).toBe(path.join(folder, 'feature-login'));
  });

  it('adds a number while the path is taken', () => {
    const taken = [path.join(folder, 'feature-login'), path.join(folder, 'feature-login-1')];
    expect(worktreePath(folder, 'feature/login', (p) => taken.includes(p))).toBe(path.join(folder, 'feature-login-2'));
  });
});

describe('worktreesDir', () => {
  const at = (...p: string[]): string => path.join(path.sep, 'w', ...p);
  const main = { path: at('repo'), isMain: true, missing: false, busy: false };

  it('is beside the main worktree', () => {
    expect(worktreesDir(main, at('elsewhere', 'x'))).toBe(at('repo.worktrees'));
  });

  it('is beside the current worktree when the main one cannot be found', () => {
    expect(worktreesDir({ ...main, missing: true }, at('repo.worktrees', 'x'))).toBe(at('repo.worktrees'));
  });

  it('follows the usual layouts of bare repositories', () => {
    expect(worktreesDir({ ...main, path: at('proj', '.bare'), bare: true }, at('x'))).toBe(at('proj'));
    expect(worktreesDir({ ...main, path: at('lib.git'), bare: true }, at('x'))).toBe(at('lib.worktrees'));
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
